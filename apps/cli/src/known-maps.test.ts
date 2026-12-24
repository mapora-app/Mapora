/**
 * ADR-0038: agents know of the maps the person put on a list, and of no
 * other; may link a topic to one by its id, and to nothing else; and learn
 * nothing of what is in it.
 */
import { afterAll, describe, expect, it } from 'vitest';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { callTool, type AgentLevel, type AgentWorkspace } from '@mapora/agent';
import type { ActorRef, Instant } from '@mapora/core';
import { openContainer } from '@mapora/persist';
import { NodeFileStore } from '@mapora/persist/node';
import { Refused, openForAgent } from './agents.ts';
import {
  allowDirect,
  knownMapsFile,
  newMapsKnownSince,
  readKnownMaps,
} from './grants.ts';
import {
  chooseKnownMaps,
  forgetMaps,
  linkBetween,
  newMapsKnownCommand,
  showKnownMaps,
} from './known-maps.ts';
import { makeMap } from './make-map.ts';
import { ProjectMap } from './project-map.ts';

const AT = '2026-12-23T09:00:00.000Z' as Instant;
const ME = 'user:local' as ActorRef;
const line = (action: string) => `agents ${action}`;
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const idOf = async (map: string) =>
  (await openContainer(new NodeFileStore(map))).document.id;

/** Work: Overview, shop/docs/Shop, Private - and Outside, in a folder beside it. */
async function maps() {
  const dir = mkdtempSync(join(tmpdir(), 'mapora-known-'));
  made.push(dir);
  const work = join(dir, 'work');
  const at = {
    overview: join(work, 'Overview.mapora'),
    shop: join(work, 'shop', 'docs', 'Shop.mapora'),
    private: join(work, 'Private.mapora'),
    outside: join(dir, 'other', 'Outside.mapora'),
  };
  for (const map of Object.values(at)) {
    mkdirSync(dirname(map), { recursive: true });
    await makeMap(map, ME, AT);
  }
  const grants = join(dir, 'profile', 'agents.json');
  const deps = (answers: string[], said: string[], interactive = true) => ({
    grantsFile: grants,
    keyboard: {
      interactive,
      ask: (q: string) => (said.push(q), Promise.resolve(answers.shift() ?? '')),
    },
    say: (text: string) => void said.push(text),
    now: () => AT,
    command: line,
  });
  /** Answer the command on `folder`: which maps, then a line about each. */
  const choose = async (answers: string[], folder = work, interactive = true) => {
    const said: string[] = [];
    await chooseKnownMaps(folder, deps(answers, said, interactive));
    return said.join('\n');
  };
  const number = async (name: string, folder = work) =>
    new RegExp(`(\\d+)  "${name}"`).exec(await choose(['no'], folder))![1]!;
  const agent = (level: AgentLevel = 'as-allowed', map = at.overview) =>
    openForAgent(map, { agent: 'claude', level }, grants, line);
  return { dir, work, at, grants, deps, choose, number, agent };
}

const names = async (agent: AgentWorkspace) => {
  const { text } = await callTool(agent, 'list_maps', {});
  return [...text.matchAll(/^- "([^"]+)" \{map=/gm)].map((m) => m[1]!).sort();
};
const write = (agent: AgentWorkspace, tool: string, args: object) =>
  callTool(agent, tool, { baseRev: agent.rev, key: crypto.randomUUID(), ...args });

describe('which maps agents know of', () => {
  it('is none until the person says - and then only those they picked', async () => {
    const { choose, number, agent } = await maps();
    const claude = await agent();
    const before = await callTool(claude, 'list_maps', {});
    expect(before.text).toContain('maps: 0');
    expect(before.text).toContain('agents --known-maps');
    expect(before.text).not.toMatch(/Shop|Private|Outside/);

    await choose([`allow ${await number('Shop')}`, '  Orders\n and stock ']);
    const after = await callTool(claude, 'list_maps', {});
    expect(await names(claude)).toEqual(['Shop']);
    expect(after.text).toContain('  about: Orders and stock');
    expect(after.text).not.toMatch(/Private|Outside|docs/);
  });

  it('leaves out the map the agent is on, and says nothing of what is in the others', async () => {
    const { at, choose, agent } = await maps();
    await choose(['allow']);
    const claude = await agent();
    expect(await names(claude)).toEqual(['Private', 'Shop']);
    const map = await idOf(at.shop);
    for (const [tool, args] of [
      ['get_outline', { map }],
      ['search', { map, query: 'shop' }],
    ] as const)
      expect((await callTool(claude, tool, args)).isError).toBe(true);
  });

  it.each(['', 'yes', 'all', 'none', 'allow 9', 'allow 0', 'allow 1 x', 'allow 1.5'])(
    'takes %j for a no',
    async (answer) => {
      const { grants, choose } = await maps();
      expect(await choose([answer])).toContain('Nothing was changed.');
      expect(existsSync(knownMapsFile(grants))).toBe(false);
    },
  );

  it('is not for a program to choose, or to look for', async () => {
    const { grants, choose } = await maps();
    const said: string[] = [];
    await expect(
      choose(['allow'], undefined, false).then((t) => said.push(t)),
    ).rejects.toThrow(Refused);
    await expect(choose(['allow'], undefined, false)).rejects.not.toThrow(/Shop|Private/);
    expect(existsSync(knownMapsFile(grants))).toBe(false);
  });

  it('is not looked for in a whole drive or the person’s own folder', async () => {
    const { choose, dir } = await maps();
    for (const wide of [parse(dir).root, homedir()])
      await expect(choose(['allow'], wide)).rejects.toThrow('Name the folder');
  });

  it('changes only what was said of the maps in that folder', async () => {
    const { dir, at, grants, deps, choose, number, agent } = await maps();
    await choose(['allow', 'far away'], dirname(at.outside));
    await choose([`allow ${await number('Shop')}`, 'Orders']);
    const claude = await agent();
    expect(await names(claude)).toEqual(['Outside', 'Shop']);
    // Enter keeps the line, - clears it.
    await choose([`allow ${await number('Shop')}`, '']);
    expect(readFileSync(knownMapsFile(grants), 'utf8')).toContain('Orders');
    await choose([`allow ${await number('Shop')}`, '-']);
    expect(readFileSync(knownMapsFile(grants), 'utf8')).not.toContain('Orders');
    await choose(['none']);
    expect(await names(claude)).toEqual(['Outside']);

    const said: string[] = [];
    showKnownMaps(deps([], said));
    expect(said.join('\n')).toContain('"Outside" - far away');
    forgetMaps(deps([], said, false));
    expect(await names(claude)).toEqual([]);
    expect(dir).toBeTruthy();
  });

  it('finds no map through a link in the file system, or in folders of packages', async () => {
    const { work, at, choose } = await maps();
    symlinkSync(at.outside, join(work, 'Linked.mapora'), 'junction');
    symlinkSync(dirname(at.outside), join(work, 'elsewhere'), 'junction');
    for (const folder of ['node_modules', '.hidden']) {
      mkdirSync(join(work, folder));
      cpSync(at.shop, join(work, folder, 'Buried.mapora'), { recursive: true });
    }
    expect(await choose(['no'])).not.toMatch(/Linked|Outside|Buried/);
  });

  it('names a map only while it is the one the person chose, where it was', async () => {
    const { at, choose, agent } = await maps();
    await choose(['allow']);
    const claude = await agent();
    renameSync(at.shop, `${at.shop}.old`);
    expect(await names(claude)).toEqual(['Private']);
    expect((await callTool(claude, 'list_maps', {})).text).toContain('not there now: 1');
    cpSync(at.outside, at.shop, { recursive: true }); // another map in its place
    expect(await names(claude)).toEqual(['Private']);
    rmSync(at.shop, { recursive: true });
    symlinkSync(`${at.shop}.old`, at.shop, 'junction'); // the same one, somewhere else
    expect(await names(claude)).toEqual(['Private']);
  });

  it('holds one map to an id: a copy is not listed beside it', async () => {
    const { work, at, grants, choose } = await maps();
    cpSync(at.shop, join(work, 'Twin.mapora'), { recursive: true });
    expect(await choose(['allow'])).toContain('is a copy of');
    expect(existsSync(knownMapsFile(grants))).toBe(false);
  });

  it('a list that cannot be understood names nothing, and is not written over', async () => {
    const { grants, choose, agent } = await maps();
    await choose(['allow']);
    const file = knownMapsFile(grants);
    for (const bad of [
      '{',
      '{"version":2,"known":[]}',
      '{"version":1,"known":[{"map":"x"}]}',
    ]) {
      writeFileSync(file, bad);
      expect(await names(await agent())).toEqual([]);
      await expect(choose(['allow'])).rejects.toThrow();
      expect(readFileSync(file, 'utf8')).toBe(bad);
    }
  });
});

describe('an agent links a topic to a map it knows of', () => {
  it('as a suggestion, or straight away where its map allows that - by relative path', async () => {
    const { at, grants, choose, agent } = await maps();
    await choose(['allow']);
    const shop = await idOf(at.shop);
    const claude = await agent();
    const root = claude.document.root;
    const asked = await write(claude, 'add_topics', {
      parent: root,
      topics: [{ text: 'Projects', children: [{ text: 'The shop', mapLink: shop }] }],
    });
    expect(asked.text).toContain('proposed:');
    expect(claude.document.topics).toHaveLength(1);
    expect(JSON.stringify(claude.document.proposals)).toContain(
      '"link":{"href":"shop/docs/Shop.mapora"}',
    );
    expect((await callTool(claude, 'list_maps', {})).text).toMatch(
      /linked from "The shop" \{#t_/,
    );

    allowDirect(grants, at.overview, claude.document.id, AT);
    expect(
      (await write(claude, 'update_topic', { id: root, mapLink: shop })).text,
    ).toContain('written:');
    const now = async () =>
      (await openContainer(new NodeFileStore(at.overview))).document;
    expect((await now()).topics[0]!.link).toEqual({ href: 'shop/docs/Shop.mapora' });
    await write(claude, 'update_topic', { id: root, mapLink: null });
    expect((await now()).topics[0]!.link).toBeUndefined();

    // The way back up, from the other map.
    const inShop = await agent('as-allowed', at.shop);
    await write(inShop, 'update_topic', {
      id: inShop.document.root,
      mapLink: claude.document.id,
    });
    expect(JSON.stringify(inShop.document.proposals)).toContain(
      '"../../Overview.mapora"',
    );
  });

  it('opens nothing by linking: the map is read only when the person allows that', async () => {
    const { at, grants, choose, agent } = await maps();
    await choose(['allow']);
    const claude = await agent();
    allowDirect(grants, at.overview, claude.document.id, AT);
    const map = await idOf(at.private);
    await write(claude, 'update_topic', { id: claude.document.root, mapLink: map });
    expect((await callTool(claude, 'linked_maps', {})).text).toContain(
      'not open to you: "Private"',
    );
    expect((await callTool(claude, 'get_outline', { map })).isError).toBe(true);
  });

  it('to nothing else: no path, no address, no map off the list, not its own', async () => {
    const { at, choose, number, agent } = await maps();
    await choose([`allow ${await number('Shop')}`]);
    const claude = await agent();
    const root = claude.document.root;
    const before = JSON.stringify(claude.document);
    for (const mapLink of [
      await idOf(at.private),
      claude.document.id,
      'Private.mapora',
      '../other/Outside.mapora',
      at.shop,
      'https://example.com/x.mapora',
      '',
      7,
      { href: 'Private.mapora' },
      [await idOf(at.shop)],
    ]) {
      for (const [tool, args] of [
        ['update_topic', { id: root, mapLink }],
        [
          'add_topics',
          { parent: root, topics: [{ text: 'x', children: [{ text: 'y', mapLink }] }] },
        ],
      ] as const)
        expect((await write(claude, tool, args)).isError, JSON.stringify(mapLink)).toBe(
          true,
        );
    }
    // Nor by saying `link` itself.
    const odd = await write(claude, 'update_topic', {
      id: root,
      link: { href: 'x.mapora' },
    });
    expect(odd.isError).toBe(true);
    expect(JSON.stringify(claude.document)).toBe(before);
  });

  it('taken off the list, it can be linked to no more, by an agent already running', async () => {
    const { at, choose, agent } = await maps();
    await choose(['allow']);
    const claude = await agent();
    await choose(['none']);
    const args = { id: claude.document.root, mapLink: await idOf(at.shop) };
    expect((await write(claude, 'update_topic', args)).isError).toBe(true);
  });

  it('only where a link can lead', () => {
    if (process.platform !== 'win32') return;
    expect(linkBetween('D:\\a\\One.mapora', 'D:\\b\\Two.mapora')).toBe('../b/Two.mapora');
    expect(linkBetween('D:\\One.mapora', 'd:\\b\\Two.mapora')).toBe('b/Two.mapora');
    expect(linkBetween('D:\\a\\One.mapora', 'C:\\b\\Two.mapora')).toBeUndefined();
  });
});

describe('a map an agent makes', () => {
  type Trial = Awaited<ReturnType<typeof maps>>;
  /** Ask an agent for a map in a new project folder beside the others. */
  const make = async (t: Trial, name: string, level: AgentLevel = 'as-allowed') => {
    const folder = join(t.work, name.toLowerCase());
    mkdirSync(folder, { recursive: true });
    const server = new ProjectMap({
      folder,
      agent: 'codex',
      level,
      grantsFile: t.grants,
      open: (root) => openForAgent(root, { agent: 'codex', level }, t.grants, line),
      now: () => AT,
      agentsLine: () => line,
      newMapsLine: line('--new-maps'),
    });
    await server.start();
    const answer = await server.call('create_map', { name });
    return { map: join(folder, `${name}.mapora`), answer, server };
  };
  const allow = (t: Trial, typed = 'allow', interactive = true) =>
    newMapsKnownCommand('allow', t.deps([typed], [], interactive));

  it('joins the list only where the person said so - and can be linked to at once', async () => {
    const t = await maps();
    const claude = await t.agent();
    const before = await make(t, 'Before');
    expect(before.answer.isError).toBe(false);
    expect(before.answer.text).not.toMatch(/^known: /m);
    expect(existsSync(knownMapsFile(t.grants))).toBe(false);

    await allow(t);
    const { map, answer } = await make(t, 'Garden');
    expect(answer.text).toContain('known: agents on other maps');
    // An agent already running on another map; the one made before stays off.
    expect(await names(claude)).toEqual(['Garden']);
    const id = await idOf(map);
    const asked = await write(claude, 'update_topic', {
      id: claude.document.root,
      mapLink: id,
    });
    expect(asked.text).toContain('proposed:');
    expect(JSON.stringify(claude.document.proposals)).toContain('"garden/Garden.mapora"');
    // Known, and no more than that.
    expect((await callTool(claude, 'get_outline', { map: id })).isError).toBe(true);
    const entry = readKnownMaps(t.grants)[0]!;
    expect(entry).toMatchObject({ id, madeBy: 'agent:codex', since: AT });
    expect(entry.about).toBeUndefined();
    const said: string[] = [];
    showKnownMaps(t.deps([], said));
    expect(said.join('\n')).toContain('"Garden" (added when agent:codex made it)');
  });

  it('is not for a program to allow, and only the word allows it', async () => {
    const t = await maps();
    await expect(allow(t, 'allow', false)).rejects.toThrow(Refused);
    for (const typed of ['', 'yes', 'allow all']) await allow(t, typed);
    expect(existsSync(knownMapsFile(t.grants))).toBe(false);
  });

  it('covers no map but the one just made', async () => {
    const t = await maps();
    await allow(t);
    const { map, server } = await make(t, 'Garden');
    expect((await server.call('create_map', { name: 'Second' })).isError).toBe(true);
    await makeMap(join(t.work, 'Mine.mapora'), ME, AT);
    expect(readKnownMaps(t.grants).map((entry) => entry.id)).toEqual([await idOf(map)]);
    // Started to read only, an agent makes none.
    expect((await make(t, 'Reader', 'read')).answer.isError).toBe(true);
    expect(readKnownMaps(t.grants)).toHaveLength(1);
  });

  it('leaves the rest of the list alone, and the list leaves it', async () => {
    const t = await maps();
    await allow(t);
    await t.choose([`allow ${await t.number('Shop')}`, 'Orders']);
    expect(newMapsKnownSince(t.grants)).toBe(AT);
    await make(t, 'Garden');
    expect(readKnownMaps(t.grants).map((entry) => entry.about)).toEqual([
      'Orders',
      undefined,
    ]);
    // Taken back: what joined stays, nothing more does.
    await newMapsKnownCommand('revoke', t.deps([], [], false));
    await make(t, 'Later');
    expect(await names(await t.agent())).toEqual(['Garden', 'Shop']);
  });

  it('forgetting the maps takes it back too, or the list would fill again', async () => {
    const t = await maps();
    await allow(t);
    forgetMaps(t.deps([], [], false));
    await make(t, 'Garden');
    expect(await names(await t.agent())).toEqual([]);
  });

  it('is made all the same where the list cannot be read, and stays off it', async () => {
    const t = await maps();
    await allow(t);
    for (const [i, bad] of [
      '{',
      '{"version":1,"newMapsSince":true,"known":[]}',
    ].entries()) {
      writeFileSync(knownMapsFile(t.grants), bad);
      const { map, answer } = await make(t, `Garden${i}`);
      expect(answer.isError).toBe(false);
      expect(answer.text).toContain('not known to agents on other maps');
      expect(existsSync(map)).toBe(true);
      expect(readFileSync(knownMapsFile(t.grants), 'utf8')).toBe(bad);
    }
  });
});
