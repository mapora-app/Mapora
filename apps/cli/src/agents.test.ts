/**
 * ADR-0032: an agent writes to a map directly only where its person allowed
 * that - for that map, in that folder, at a keyboard.
 *
 * The list of allowed maps is a file path handed in, so these tests keep
 * their own in a temporary folder. Nothing here reads or writes the list in
 * the profile of whoever runs them.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { callTool } from '@mapora/agent';
import { syntheticDocument } from '@mapora/core';
import { openContainer, saveContainer } from '@mapora/persist';
import { NodeFileStore } from '@mapora/persist/node';
import {
  ALLOW_WORD,
  Refused,
  agentsCommand,
  newMapsCommand,
  openForAgent,
  type AgentsDeps,
  type Keyboard,
} from './agents.ts';
import {
  GrantsUnreadable,
  allowDirect,
  canonical,
  directAllowed,
  grantFor,
  newMapsDirectSince,
  newMapsFile,
  readGrants,
  revokeDirect,
} from './grants.ts';

const AT = '2026-11-17T09:00:00.000Z';
const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

/** A folder with a map in it and a place for the list - not yet written. */
async function setup(
  name = 'Plan',
): Promise<{ dir: string; map: string; grants: string; id: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'mapora-agents-'));
  made.push(dir);
  const map = join(dir, `${name}.mapora`);
  await saveContainer(new NodeFileStore(map), syntheticDocument({ topics: 1 }));
  const { id } = (await openContainer(new NodeFileStore(map))).document;
  return { dir, map, grants: join(dir, 'profile', 'agents.json'), id };
}

const line = (action: string) => `mapora agents <map> ${action}`;
const topics = async (map: string) =>
  (await openContainer(new NodeFileStore(map))).document.topics.length;

async function add(
  map: string,
  grants: string,
  level: 'write' | 'suggest' | 'as-allowed' = 'write',
) {
  const workspace = await openForAgent(map, { agent: 'claude', level }, grants, line);
  return callTool(workspace, 'add_topics', {
    baseRev: workspace.rev,
    key: 'k',
    parent: workspace.document.root,
    topics: [{ text: 'From the agent' }],
  });
}

describe('the list of maps agents may change directly', () => {
  it('allows nothing until the person allows a map, and that map only', async () => {
    const { map, grants, id } = await setup();
    expect(readGrants(grants)).toEqual([]);
    expect(directAllowed(grants, map, id)).toBe(false);

    allowDirect(grants, map, id, AT);
    expect(directAllowed(grants, map, id)).toBe(true);
    expect(grantFor(grants, map, id)).toEqual({ map: canonical(map), id, since: AT });
    expect(JSON.parse(await readFile(grants, 'utf8'))).toEqual({
      version: 1,
      direct: [{ map: canonical(map), id, since: AT }],
    });
  });

  it('is about the map as well as the folder: another map put there is not allowed', async () => {
    const { map, grants, id } = await setup();
    allowDirect(grants, map, id, AT);
    await rm(map, { recursive: true });
    const another = `${id.slice(0, -1)}${id.endsWith('0') ? '1' : '0'}`;
    await saveContainer(new NodeFileStore(map), {
      ...syntheticDocument({ topics: 2 }),
      id: another as never,
    });
    const other = (await openContainer(new NodeFileStore(map))).document.id;
    expect(other).not.toBe(id);
    expect(directAllowed(grants, map, other)).toBe(false);
  });

  it('does not travel with the map: a copy somewhere else is not allowed', async () => {
    const { dir, map, grants, id } = await setup();
    allowDirect(grants, map, id, AT);
    const copy = join(dir, 'Copy.mapora');
    await cp(map, copy, { recursive: true });
    expect((await openContainer(new NodeFileStore(copy))).document.id).toBe(id);
    expect(directAllowed(grants, copy, id)).toBe(false);
    // And nothing in the map's own folder says anything about it.
    for (const file of ['meta.json', 'document.json']) {
      expect(await readFile(join(map, file), 'utf8')).not.toMatch(/direct|allow|grant/i);
    }
  });

  it('knows a folder by any spelling of its path', async () => {
    const { map, grants, id } = await setup();
    allowDirect(grants, map, id, AT);
    expect(directAllowed(grants, join(map, '..', 'Plan.mapora'), id)).toBe(true);
    expect(
      directAllowed(grants, `${map}${process.platform === 'win32' ? '\\' : '/'}`, id),
    ).toBe(true);
    if (process.platform === 'win32') {
      expect(directAllowed(grants, map.toUpperCase(), id)).toBe(true);
      // Renamed to another case of its name: one folder still, to Windows.
      const aside = join(dirname(map), 'aside.mapora');
      await rename(map, aside);
      await rename(aside, join(dirname(map), 'PLAN.mapora'));
      expect(directAllowed(grants, map, id)).toBe(true);
    }
  });

  it('takes one map back and leaves the others', async () => {
    const one = await setup('One');
    const two = await setup('Two');
    allowDirect(one.grants, one.map, one.id, AT);
    allowDirect(one.grants, two.map, two.id, AT);
    expect(revokeDirect(one.grants, one.map)).toBe(true);
    expect(revokeDirect(one.grants, one.map)).toBe(false);
    expect(directAllowed(one.grants, one.map, one.id)).toBe(false);
    expect(directAllowed(one.grants, two.map, two.id)).toBe(true);
  });

  it('allows nothing when the list cannot be understood, and is not written over', async () => {
    const { map, grants, id } = await setup();
    allowDirect(grants, map, id, AT);
    const broken = [
      '{',
      '[]',
      'null',
      '{"version":2,"direct":[]}',
      '{"version":1,"direct":[{"map":7}]}',
      '{"version":1,"direct":"all"}',
    ];
    for (const text of broken) {
      await writeFile(grants, text);
      expect(directAllowed(grants, map, id)).toBe(false);
      expect(() => readGrants(grants)).toThrow(GrantsUnreadable);
      expect(() => allowDirect(grants, map, id, AT)).toThrow(GrantsUnreadable);
      expect(await readFile(grants, 'utf8')).toBe(text);
    }
  });
});

describe('starting an agent on a map', () => {
  it('refuses one started to write where the person has not allowed it - and writes nothing', async () => {
    const { map, grants } = await setup();
    const started = openForAgent(map, { agent: 'claude', level: 'write' }, grants, line);
    await expect(started).rejects.toThrow(Refused);
    await expect(started).rejects.toThrow(/its person has not allowed it/);
    // It says how the PERSON allows it, and that an agent must not.
    await expect(started).rejects.toThrow('mapora agents <map> --allow-direct');
    await expect(started).rejects.toThrow(
      /An agent must not run it for them, or look for a way round it/,
    );
    expect(await topics(map)).toBe(1);
  });

  it('lets it suggest or read there all the same', async () => {
    const { map, grants } = await setup();
    const proposed = await add(map, grants, 'suggest');
    expect(proposed.isError).toBe(false);
    expect(proposed.text).toContain('proposed: p_');
    expect(await topics(map)).toBe(1);
    const reader = await openForAgent(
      map,
      { agent: 'claude', level: 'read' },
      grants,
      line,
    );
    expect((await callTool(reader, 'get_outline', {})).isError).toBe(false);
  });

  it('lets it write where the person allowed it, stamped as the agent', async () => {
    const { map, grants, id } = await setup();
    allowDirect(grants, map, id, AT);
    const added = await add(map, grants);
    expect(added.isError).toBe(false);
    const saved = (await openContainer(new NodeFileStore(map))).document;
    expect(saved.topics).toHaveLength(2);
    expect(
      saved.topics.find((t) => t.text[0]?.t === 'From the agent')?.provenance?.createdBy,
    ).toBe('agent:claude');
  });

  it('stops a running agent at its next write once the person takes it back', async () => {
    const { map, grants, id } = await setup();
    allowDirect(grants, map, id, AT);
    const workspace = await openForAgent(
      map,
      { agent: 'claude', level: 'write' },
      grants,
      line,
    );
    const write = (key: string) =>
      callTool(workspace, 'add_topics', {
        baseRev: workspace.rev,
        key,
        parent: workspace.document.root,
        topics: [{ text: key }],
      });
    expect((await write('first')).isError).toBe(false);
    revokeDirect(grants, map);
    const refused = await write('second');
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/^refused: not-allowed\n/);
    expect(await topics(map)).toBe(2);
    // A broken list is a no, too - not a crash, and not a yes.
    allowDirect(grants, map, id, AT);
    expect((await write('third')).isError).toBe(false);
    await writeFile(grants, 'not a list');
    expect((await write('fourth')).text).toMatch(/^refused: not-allowed\n/);
    expect(await topics(map)).toBe(3);
  });

  it('started with no level, follows the list: suggests until the map is allowed, writes once it is (ADR-0033)', async () => {
    const { map, grants, id } = await setup();
    const suggested = await add(map, grants, 'as-allowed');
    expect(suggested.isError).toBe(false);
    expect(suggested.text).toContain('proposed: p_');
    expect(await topics(map)).toBe(1);
    // A copy of the list's entry for another map allows nothing here.
    const other = await setup('Other');
    allowDirect(grants, other.map, other.id, AT);
    expect((await add(map, grants, 'as-allowed')).text).toContain('proposed: p_');
    allowDirect(grants, map, id, AT);
    const written = await add(map, grants, 'as-allowed');
    expect(written.text).toContain('written: straight into the map');
    expect(await topics(map)).toBe(2);
    // Taken back, or a list that cannot be read: it suggests again.
    revokeDirect(grants, map);
    expect((await add(map, grants, 'as-allowed')).text).toContain('proposed: p_');
    allowDirect(grants, map, id, AT);
    await writeFile(grants, 'not a list');
    expect((await add(map, grants, 'as-allowed')).text).toContain('proposed: p_');
    expect(await topics(map)).toBe(2);
  });
});

describe('mapora agents', () => {
  function deps(
    grants: string,
    typed?: string,
  ): AgentsDeps & { said: string[]; asked: string[] } {
    const said: string[] = [];
    const asked: string[] = [];
    const keyboard: Keyboard = {
      interactive: typed !== undefined,
      ask: async (question) => {
        asked.push(question);
        if (typed === undefined) throw new Error('nobody is there to ask');
        return typed;
      },
    };
    return {
      grantsFile: grants,
      keyboard,
      say: (text) => said.push(text),
      now: () => AT,
      command: line,
      said,
      asked,
    };
  }

  it('says what agents may do to a map, and how the person changes it', async () => {
    const { map, grants, id } = await setup();
    const before = deps(grants);
    await agentsCommand(map, 'show', before);
    expect(before.said.join('\n')).toContain('agents may not change it directly');
    expect(before.said.join('\n')).toContain('--allow-direct');

    allowDirect(grants, map, id, AT);
    const after = deps(grants);
    await agentsCommand(map, 'show', after);
    expect(after.said.join('\n')).toContain(
      'agents may change it directly - you allowed that on 2026-11-17',
    );
    expect(after.said.join('\n')).toContain('--suggest-only');
  });

  it('will not allow a map for a program: it takes a person at a keyboard', async () => {
    const { map, grants, id } = await setup();
    const program = deps(grants);
    const tried = agentsCommand(map, 'allow', program);
    await expect(tried).rejects.toThrow(Refused);
    await expect(tried).rejects.toThrow(/nothing was changed/);
    await expect(tried).rejects.toThrow(/If you are an agent: do not try another way/);
    expect(program.asked).toEqual([]);
    expect(directAllowed(grants, map, id)).toBe(false);
    expect(readGrants(grants)).toEqual([]);
  });

  it('allows it when the person types the word, having been told what it means', async () => {
    const { map, grants, id } = await setup();
    const person = deps(grants, `  ${ALLOW_WORD.toUpperCase()} `);
    await agentsCommand(map, 'allow', person);
    expect(person.asked).toHaveLength(1);
    const told = person.said.join('\n');
    expect(told).toContain('Allow agents to change "Plan" directly?');
    expect(told).toContain(canonical(map));
    expect(told).toContain('with nothing held for you to accept first');
    expect(told).toContain('--suggest-only');
    expect(grantFor(grants, map, id)).toEqual({ map: canonical(map), id, since: AT });
  });

  it('leaves it as it is for any other answer', async () => {
    const { map, grants, id } = await setup();
    for (const typed of ['', 'y', 'yes', 'allow it', 'Plan']) {
      const person = deps(grants, typed);
      await agentsCommand(map, 'allow', person);
      expect(person.said.at(-1)).toMatch(/^Left as it is/);
    }
    expect(directAllowed(grants, map, id)).toBe(false);
  });

  it('takes it back without asking anyone - saying no is always allowed', async () => {
    const { map, grants, id } = await setup();
    allowDirect(grants, map, id, AT);
    const program = deps(grants);
    await agentsCommand(map, 'revoke', program);
    expect(program.said[0]).toMatch(/^Agents can now only suggest changes to "Plan"/);
    expect(directAllowed(grants, map, id)).toBe(false);
    await agentsCommand(map, 'revoke', program);
    expect(program.said[1]).toMatch(/^Agents could already only suggest/);
  });

  it('says so when the list cannot be read, rather than allow over it', async () => {
    const { map, grants } = await setup();
    await mkdir(dirname(grants), { recursive: true });
    await writeFile(grants, 'garbage');
    await expect(agentsCommand(map, 'show', deps(grants))).rejects.toThrow(
      GrantsUnreadable,
    );
    await expect(agentsCommand(map, 'allow', deps(grants, ALLOW_WORD))).rejects.toThrow(
      GrantsUnreadable,
    );
    expect(await readFile(grants, 'utf8')).toBe('garbage');
  });

  describe('--new-maps: maps an agent makes (ADR-0034)', () => {
    it('is not allowed until the person types the word, and says what it covers', async () => {
      const { map, grants, id } = await setup();
      for (const typed of ['', 'y', 'yes'])
        await newMapsCommand('allow', deps(grants, typed));
      expect(newMapsDirectSince(grants)).toBeUndefined();
      const person = deps(grants, ALLOW_WORD);
      await newMapsCommand('allow', person);
      expect(person.said.join('\n')).toContain('only new, empty maps an agent makes');
      expect(newMapsDirectSince(grants)).toBe(AT);
      // It is about new maps: one that is here already is not allowed by it.
      expect(readGrants(grants)).toEqual([]);
      expect(directAllowed(grants, map, id)).toBe(false);
      expect((await add(map, grants, 'as-allowed')).text).toContain('proposed: p_');
    });

    it('is not for a program to allow, but anyone may take it back', async () => {
      const { grants } = await setup();
      const program = deps(grants);
      await expect(newMapsCommand('allow', program)).rejects.toThrow(
        /If you are an agent: do not try another way/,
      );
      expect(program.asked).toEqual([]);
      expect(newMapsDirectSince(grants)).toBeUndefined();
      await newMapsCommand('allow', deps(grants, ALLOW_WORD));
      await newMapsCommand('revoke', program);
      expect(newMapsDirectSince(grants)).toBeUndefined();
    });

    it('takes nothing it cannot read for a yes', async () => {
      const { grants } = await setup();
      await mkdir(dirname(grants), { recursive: true });
      for (const text of [
        '{',
        'null',
        'true',
        '{"version":2,"direct":true,"since":"x"}',
        '{"version":1,"direct":"true","since":"x"}',
        '{"version":1,"direct":true}',
      ]) {
        await writeFile(newMapsFile(grants), text);
        expect(() => newMapsDirectSince(grants)).toThrow(GrantsUnreadable);
        await expect(newMapsCommand('allow', deps(grants, ALLOW_WORD))).rejects.toThrow(
          GrantsUnreadable,
        );
        expect(await readFile(newMapsFile(grants), 'utf8')).toBe(text);
      }
    });
  });
});
