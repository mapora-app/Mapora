/**
 * ADR-0034: a server started in a project with no map waits for one, and may
 * make one. The person's say is a file handed in, so nothing here reads or
 * writes the profile of whoever runs the tests.
 */
import { afterAll, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, parse } from 'node:path';
import { type AgentLevel, type ToolResult } from '@mapora/agent';
import type { ActorRef, Instant } from '@mapora/core';
import { openContainer } from '@mapora/persist';
import { NodeFileStore } from '@mapora/persist/node';
import { openForAgent } from './agents.ts';
import {
  allowNewMapsDirect,
  directAllowed,
  newMapsFile,
  readGrants,
  revokeNewMapsDirect,
} from './grants.ts';
import { makeMap } from './make-map.ts';
import { ProjectMap, nameProblem } from './project-map.ts';
import { isProject } from './find-map.ts';

const AT = '2026-12-22T09:00:00.000Z' as Instant;
const ME = 'user:local' as ActorRef;
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A project folder, and the person's profile somewhere else. */
function project(...folders: string[]): { here: string; grants: string } {
  const dir = mkdtempSync(join(tmpdir(), 'mapora-project-'));
  made.push(dir);
  const here = join(dir, 'Garden');
  mkdirSync(here);
  for (const folder of folders) mkdirSync(join(here, folder), { recursive: true });
  return { here, grants: join(dir, 'profile', 'agents.json') };
}

async function serve(
  where: { here: string; grants: string },
  level: AgentLevel = 'as-allowed',
) {
  const server = new ProjectMap({
    folder: where.here,
    agent: 'codex',
    level,
    grantsFile: where.grants,
    open: (root) =>
      openForAgent(
        root,
        { agent: 'codex', level },
        where.grants,
        (action) => `agents <map> ${action}`,
      ),
    now: () => AT,
    agentsLine: () => (action) => `agents <map> ${action}`,
    newMapsLine: 'agents --new-maps --allow-direct',
  });
  const started = await server.start();
  return {
    server,
    started,
    call: (name: string, args: unknown = {}) => server.call(name, args),
  };
}

const read = async (map: string) =>
  (await openContainer(new NodeFileStore(map))).document;

/** Write one topic, from what `create_map` or `get_outline` answered. */
function addTo(server: ProjectMap, shown: ToolResult): Promise<ToolResult> {
  return server.call('add_topics', {
    baseRev: /rev: (\S+)/.exec(shown.text)![1]!,
    key: crypto.randomUUID(),
    parent: /\{#(t_\w+)/.exec(shown.text)![1]!,
    topics: [{ text: 'From the agent' }],
  });
}

describe('a project with no map', () => {
  it('is served all the same: every tool says there is none, and makes none', async () => {
    const where = project();
    const { server, started, call } = await serve(where);
    expect(started).toBe(false);
    for (const tool of server.tools.filter((t) => t.name !== 'create_map')) {
      const answer = await call(tool.name);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain('no map yet');
      expect(answer.text).toContain('If they have not, carry on without a map');
    }
    expect((await call('no_such_tool')).text).toContain('there is no tool');
    expect(readdirSync(where.here)).toEqual([]);
  });

  it('goes on with a map made meanwhile, on the next call, with the same tools', async () => {
    const where = project();
    const { server, call } = await serve(where);
    const tools = server.tools;
    expect((await call('get_outline')).isError).toBe(true);
    await makeMap(join(where.here, 'Later.mapora'), ME, AT);
    const outline = await call('get_outline');
    expect(outline.isError).toBe(false);
    expect(outline.text).toContain('# Later');
    expect(server.tools).toBe(tools);
    // And stays with it: a second map beside it changes nothing here.
    await makeMap(join(where.here, 'Another.mapora'), ME, AT);
    expect((await call('get_outline')).text).toContain('# Later');
  });

  /** Opening one would clear away the files of whoever is saving it. */
  it('leaves a map alone while its first save is under way', async () => {
    const where = project('New.mapora/crdt');
    const staged = join(where.here, 'New.mapora', 'document.json.tmp-1');
    writeFileSync(staged, '{}');
    const { call, started } = await serve(where);
    expect(started).toBe(false);
    expect((await call('get_outline')).text).toContain('has not been saved whole');
    expect(existsSync(staged)).toBe(true);
    expect((await call('create_map')).isError).toBe(true);
    expect(existsSync(staged)).toBe(true);
  });

  it('chooses no map between two', async () => {
    const where = project();
    await makeMap(join(where.here, 'A.mapora'), ME, AT);
    await makeMap(join(where.here, 'B.mapora'), ME, AT);
    const { call, started } = await serve(where);
    expect(started).toBe(false);
    const answer = await call('get_outline');
    expect(answer.text).toContain('no map chosen: 2 maps');
    // Names of files in a project are not Mapora's words: marked as data.
    expect(answer.text).toMatch(
      /<mapora:content [^>]*>\n.*A\.mapora\n.*B\.mapora\n<\/mapora:content/,
    );
    expect((await call('create_map')).isError).toBe(true);
  });
});

describe('create_map', () => {
  it("makes the project's map, as the agent, and goes on with it in the same session", async () => {
    const where = project('docs');
    const { server, call } = await serve(where);
    const answer = await call('create_map');
    const map = join(where.here, 'docs', 'Garden.mapora');
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain(`made: ${map}`);
    expect(answer.text).toContain('agents: may suggest changes');
    const document = await read(map);
    expect(document.topics).toHaveLength(1);
    expect(document.topics[0]!.provenance?.createdBy).toBe('agent:codex');
    expect((await addTo(server, answer)).text).toContain('proposed: p_');
    expect((await read(map)).topics).toHaveLength(1);
    expect((await call('create_map', { name: 'Second' })).text).toContain(
      'has a map already',
    );
  });

  it('puts it where it is asked to', async () => {
    const inProject = project('docs');
    await (
      await serve(inProject)
    ).call('create_map', { name: 'Učenje.mapora', folder: 'project' });
    expect((await read(join(inProject.here, 'Učenje.mapora'))).topics[0]!.text).toEqual([
      { t: 'Učenje' },
    ]);
    const inDocs = project();
    await (await serve(inDocs)).call('create_map', { folder: 'docs' });
    expect(existsSync(join(inDocs.here, 'docs', 'Garden.mapora', 'meta.json'))).toBe(
      true,
    );
    const noDocs = project();
    await (await serve(noDocs)).call('create_map');
    expect(existsSync(join(noDocs.here, 'Garden.mapora', 'meta.json'))).toBe(true);
  });

  it('starts with direct writes only where the person allowed that for new maps', async () => {
    const without = project();
    const first = await serve(without);
    const held = await first.call('create_map', { direct: true });
    expect(held.isError).toBe(false);
    expect(held.text).toContain(
      'may only suggest changes to it - the person has not allowed new maps',
    );
    expect(held.text).toContain('do not run these yourself');
    expect((await addTo(first.server, held)).text).toContain('proposed: p_');
    expect(existsSync(without.grants)).toBe(false);

    const allowed = project();
    allowNewMapsDirect(allowed.grants, AT);
    const second = await serve(allowed);
    const direct = await second.call('create_map', { direct: true });
    expect(direct.text).toContain('agents: may change it directly');
    expect((await addTo(second.server, direct)).text).toContain(
      'written: straight into the map',
    );
    const map = join(allowed.here, 'Garden.mapora');
    expect((await read(map)).topics).toHaveLength(2);
    // An entry like any other, for this map alone: the app shows it and switches it off.
    expect(readGrants(allowed.grants)).toEqual([
      {
        map: expect.stringMatching(/Garden\.mapora$/),
        id: (await read(map)).id,
        since: AT,
      },
    ]);
  });

  it('starts with suggestions when nobody asked for more, even where more is allowed', async () => {
    const where = project();
    allowNewMapsDirect(where.grants, AT);
    const { server, call } = await serve(where);
    const answer = await call('create_map');
    expect(answer.text).toContain('agents: may suggest changes');
    expect((await addTo(server, answer)).text).toContain('proposed: p_');
    expect(readGrants(where.grants)).toEqual([]);
  });

  it('gives no map that is already there direct writes, by any way of asking', async () => {
    const where = project();
    allowNewMapsDirect(where.grants, AT);
    const map = join(where.here, 'Mine.mapora');
    const id = await makeMap(map, ME, AT);
    const { server, call } = await serve(where);
    expect(server.tools.map((t) => t.name)).not.toContain('create_map');
    expect((await call('create_map', { name: 'Mine', direct: true })).isError).toBe(true);
    // Started before the map was there, so the tool is offered - and refuses.
    const early = project();
    allowNewMapsDirect(early.grants, AT);
    const waiting = await serve(early);
    const mine = join(early.here, 'Mine.mapora');
    const mineId = await makeMap(mine, ME, AT);
    expect(
      (await waiting.call('create_map', { name: 'Mine', direct: true })).text,
    ).toContain('has a map already');
    expect(directAllowed(where.grants, map, id)).toBe(false);
    expect(directAllowed(early.grants, mine, mineId)).toBe(false);
  });

  it('takes a file it cannot read, or one taken back, for a no', async () => {
    const broken = project();
    allowNewMapsDirect(broken.grants, AT);
    writeFileSync(newMapsFile(broken.grants), '{"version":1,"direct":"yes"}');
    expect(
      (await (await serve(broken)).call('create_map', { direct: true })).text,
    ).toContain('may only suggest');
    const back = project();
    allowNewMapsDirect(back.grants, AT);
    const { call } = await serve(back);
    revokeNewMapsDirect(back.grants);
    expect((await call('create_map', { direct: true })).text).toContain(
      'may only suggest',
    );
    expect(readGrants(back.grants)).toEqual([]);
  });

  it('is less for an agent started with less: no direct writes to suggest, no map to read only', async () => {
    const where = project();
    allowNewMapsDirect(where.grants, AT);
    const suggesting = await serve(where, 'suggest');
    const tool = suggesting.server.tools.find((t) => t.name === 'create_map')!;
    expect(Object.keys(tool.inputSchema['properties'] as object)).toEqual([
      'name',
      'folder',
    ]);
    expect((await suggesting.call('create_map', { direct: true })).text).toContain(
      'may suggest changes',
    );
    expect(readGrants(where.grants)).toEqual([]);
    const reading = project();
    const reader = await serve(reading, 'read');
    expect((await reader.call('create_map')).text).toContain('there is no tool');
    expect(readdirSync(reading.here)).toEqual([]);
  });

  it('makes nothing outside the project, whatever the name says', async () => {
    const where = project();
    const { call } = await serve(where);
    for (const name of [
      '../Out',
      '..\\Out',
      'C:\\Out',
      'a/b',
      '..',
      '.hidden',
      'x.',
      'NUL',
      'com1.x',
      ' ',
      '',
      'a\u202Eb',
      'a\u200Bb',
      'a\nb',
      'x'.repeat(81),
      7,
    ]) {
      const answer = await call('create_map', { name });
      expect(answer.isError, String(name)).toBe(true);
    }
    for (const args of [{ folder: '..' }, { folder: 'src' }, { direct: 'true' }]) {
      expect((await call('create_map', args)).isError).toBe(true);
    }
    expect(readdirSync(where.here)).toEqual([]);
    expect(readdirSync(join(where.here, '..'))).toEqual(['Garden']);
    expect(nameProblem('Učenje 2027 – план')).toBeUndefined();
  });

  it('does not follow a docs folder that is a link out of the project', async () => {
    const where = project();
    const elsewhere = project().here;
    symlinkSync(elsewhere, join(where.here, 'docs'), 'junction');
    const { call } = await serve(where);
    expect((await call('create_map', { folder: 'docs' })).text).toContain(
      'docs is not a folder of this project',
    );
    expect(readdirSync(elsewhere)).toEqual([]);
    expect((await call('create_map')).text).toContain(
      join(basename(where.here), 'Garden.mapora'),
    );
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("knows the person's own folder and a whole drive are not a project", () => {
    const { here } = project();
    expect(isProject(here, tmpdir())).toBe(true);
    expect(isProject(here, here)).toBe(false);
    expect(isProject(parse(here).root, here)).toBe(false);
  });

  it('lets two agents asked at once make one map between them', async () => {
    const where = project();
    const [a, b] = [await serve(where), await serve(where)];
    const answers = await Promise.all([a.call('create_map'), b.call('create_map')]);
    expect(answers.filter((x) => !x.isError)).toHaveLength(1);
    expect(readdirSync(where.here)).toEqual(['Garden.mapora']);
    // Nor does one start in a folder another has only just made.
    const empty = join(project('Begun.mapora').here, 'Begun.mapora');
    await expect(makeMap(empty, ME, AT)).rejects.toThrow('may be on its way into it');
    // The other carries on with it.
    expect((await a.call('get_outline')).text).toContain('# Garden');
    expect((await b.call('get_outline')).text).toContain('# Garden');
  });
});
