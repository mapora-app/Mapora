/**
 * ADR-0037: an agent reads the maps its own links to - only those the person
 * chose, at a keyboard, for that map; only through links; and never writes.
 */
import { afterAll, describe, expect, it } from 'vitest';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SharedMap, callTool, walkLinked, type AgentLevel } from '@mapora/agent';
import { apply, type ActorRef, type Instant, type TopicId } from '@mapora/core';
import { openContainer } from '@mapora/persist';
import { NodeFileStore } from '@mapora/persist/node';
import { Refused, openForAgent } from './agents.ts';
import { linkedMapsFile } from './grants.ts';
import { linkedCommand, mapReader } from './linked-maps.ts';
import { makeMap } from './make-map.ts';

const AT = '2026-12-23T09:00:00.000Z' as Instant;
const ME = 'user:local' as ActorRef;
const line = (action: string) => `agents <map> ${action}`;
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

let n = 0;
/** Give the map at `root` a topic - with a link, when there is one. */
async function put(
  root: string,
  text: string,
  href?: string,
  note?: string,
): Promise<void> {
  const map = await SharedMap.open(new NodeFileStore(root));
  const result = apply(
    map.document,
    [
      {
        op: 'createTopic',
        id: `t_${String(++n).padStart(26, '0')}` as TopicId,
        parent: map.document.root,
        index: 0,
        patch: {
          text: [{ t: text }],
          ...(note !== undefined ? { note: [{ t: note }] } : {}),
          ...(href !== undefined ? { link: { href } } : {}),
        },
      },
    ],
    { actor: ME, at: AT },
  );
  if (!result.ok) throw new Error(result.error.message);
  await map.commit(result.document);
}

/** Overview links to Shop and Private; Shop, in its project's docs, to Login; Login back to Overview. */
async function maps() {
  const dir = mkdtempSync(join(tmpdir(), 'mapora-linked-'));
  made.push(dir);
  const at = {
    overview: join(dir, 'Overview.mapora'),
    shop: join(dir, 'shop', 'docs', 'Shop.mapora'),
    login: join(dir, 'login', 'Login.mapora'),
    private: join(dir, 'Private.mapora'),
    unlinked: join(dir, 'Unlinked.mapora'),
  };
  for (const map of Object.values(at)) {
    mkdirSync(dirname(map), { recursive: true });
    await makeMap(map, ME, AT);
  }
  await put(at.overview, 'The shop', 'shop/docs/Shop.mapora');
  await put(at.overview, 'My own things', 'Private.mapora');
  await put(at.shop, 'Signs in with', '../../login/Login.mapora');
  await put(at.shop, 'Checkout', undefined, 'Tokens last one hour.');
  await put(at.login, 'Token lifetime', undefined, 'One hour, because of the shop.');
  await put(at.login, 'All of it', '../Overview.mapora');
  await put(at.private, 'Secret plan');
  await put(at.unlinked, 'Token elsewhere');
  const grants = join(dir, 'profile', 'agents.json');
  const allow = async (answer: string, map = at.overview, interactive = true) => {
    const said: string[] = [];
    await linkedCommand(map, 'allow', {
      grantsFile: grants,
      keyboard: { interactive, ask: (q) => (said.push(q), Promise.resolve(answer)) },
      say: (text) => said.push(text),
      now: () => AT,
      command: line,
    });
    return said.join('\n');
  };
  const agent = (level: AgentLevel = 'as-allowed', map = at.overview) =>
    openForAgent(map, { agent: 'claude', level }, grants, line);
  return { dir, at, grants, allow, agent };
}

const idOf = async (map: string) =>
  (await openContainer(new NodeFileStore(map))).document.id;
type Agent = Awaited<ReturnType<Awaited<ReturnType<typeof maps>>['agent']>>;
const listed = async (agent: Agent) => {
  const { text } = await callTool(agent, 'linked_maps', {});
  return {
    text,
    open: [...text.matchAll(/^- "([^"]+)" \{map=/gm)].map((m) => m[1]),
    closed: [...text.matchAll(/^- not open to you: "([^"]+)"/gm)].map((m) => m[1]),
  };
};

describe('reading linked maps', () => {
  it('opens nothing until the person says so - and says how they would', async () => {
    const { at, agent } = await maps();
    const claude = await agent();
    const { text, open, closed } = await listed(claude);
    expect(open).toEqual([]);
    expect(closed?.sort()).toEqual(['Private', 'Shop']);
    expect(text).toContain('not allowed: 2');
    expect(text).toContain('agents <map> --allow-linked');
    // Not by its id either, if the agent has it from somewhere.
    const tried = await callTool(claude, 'get_outline', { map: await idOf(at.shop) });
    expect(tried.isError).toBe(true);
    expect(
      (await callTool(claude, 'search', { query: 'token', map: 'all' })).text,
    ).toContain('matches: 0');
  });

  it('opens every map found when the person allows all, through one another', async () => {
    const { at, allow, agent } = await maps();
    const said = await allow('allow');
    for (const name of ['Shop', 'Private', 'Login']) expect(said).toContain(`"${name}"`);
    expect(said).not.toContain('Unlinked');
    const claude = await agent();
    expect((await listed(claude)).open?.sort()).toEqual(['Login', 'Private', 'Shop']);

    const shop = await callTool(claude, 'get_outline', { map: await idOf(at.shop) });
    expect(shop.text).toContain('Tokens last one hour.');
    expect(shop.text).toContain('linked - read only');
    expect(shop.text).not.toMatch(/^rev: /m);

    const found = await callTool(claude, 'search', { query: 'token', map: 'all' });
    expect(found.text).toContain('maps: 4');
    expect(found.text).toMatch(/in "Shop" \{map=doc_\w+\}:\n- "Checkout"/);
    expect(found.text).toMatch(/in "Login" \{map=doc_\w+\}:\n- "Token lifetime"/);
    expect(found.text).not.toContain('elsewhere');
    const id = /"Token lifetime" \{#(t_\w+)/.exec(found.text)![1]!;
    const topic = await callTool(claude, 'get_topic', { map: await idOf(at.login), id });
    expect(topic.text).toContain('because of the shop');
  });

  it('opens only the ones picked by number, and nothing beyond a closed one', async () => {
    const { allow, agent } = await maps();
    const said = await allow('nothing');
    const number = (name: string) => new RegExp(`(\\d+)  "${name}"`).exec(said)![1]!;
    await allow(`allow ${number('Private')}, ${number('Login')}`);
    // Login is allowed, but only Shop leads there.
    expect((await listed(await agent())).open).toEqual(['Private']);
    await allow(`allow ${number('Shop')}`);
    const { open, closed } = await listed(await agent());
    expect(open).toEqual(['Shop']);
    expect(closed?.sort()).toEqual(['Login', 'Private']);
  });

  it.each(['', 'yes', 'all', 'allow 9', 'allow 0', 'allow -1', 'allow all', 'allow 1 x'])(
    'takes %j for a no',
    async (answer) => {
      const { grants, allow } = await maps();
      expect(await allow(answer)).toContain('Nothing was changed.');
      expect(existsSync(linkedMapsFile(grants))).toBe(false);
    },
  );

  it('is not for a program to allow', async () => {
    const { grants, allow } = await maps();
    await expect(allow('allow', undefined, false)).rejects.toThrow(Refused);
    expect(existsSync(linkedMapsFile(grants))).toBe(false);
  });

  it('holds for the map it was given for, and no other', async () => {
    const { at, allow, agent } = await maps();
    await allow('allow');
    expect((await listed(await agent('read', at.shop))).open).toEqual([]);
    // A copy of the map elsewhere is another map.
    const copy = join(dirname(at.overview), 'Copy.mapora');
    cpSync(at.overview, copy, { recursive: true });
    expect((await listed(await agent('read', copy))).open).toEqual([]);
  });

  it('a map linked later, or put in the place of an allowed one, stays closed', async () => {
    const { at, allow, agent } = await maps();
    await allow('allow');
    const claude = await agent();
    await put(at.shop, 'New link', '../../Unlinked.mapora');
    expect((await listed(claude)).closed).toEqual(['Unlinked']);
    renameSync(at.private, `${at.private}.old`);
    cpSync(at.unlinked, at.private, { recursive: true });
    expect((await listed(claude)).open?.sort()).toEqual(['Login', 'Shop']);
  });

  it('taking it back holds at once, for an agent already running', async () => {
    const { at, grants, allow, agent } = await maps();
    await allow('allow');
    const claude = await agent();
    expect((await listed(claude)).open).toHaveLength(3);
    const said: string[] = [];
    await linkedCommand(at.overview, 'revoke', {
      grantsFile: grants,
      keyboard: { interactive: false, ask: () => Promise.reject(new Error('asked')) },
      say: (text) => said.push(text),
      now: () => AT,
      command: line,
    });
    expect(said.join()).toContain('no longer');
    expect((await listed(claude)).open).toEqual([]);
  });

  it('a list that cannot be understood opens nothing, and is not written over', async () => {
    const { grants, allow, agent } = await maps();
    await allow('allow');
    const file = linkedMapsFile(grants);
    for (const bad of [
      '{',
      '{"version":2,"read":[]}',
      '{"version":1,"read":[{"from":"x"}]}',
    ]) {
      writeFileSync(file, bad);
      expect((await listed(await agent())).open).toEqual([]);
      await expect(allow('allow')).rejects.toThrow();
      expect(readFileSync(file, 'utf8')).toBe(bad);
    }
  });

  it('reads what is saved now, and writes only to its own map', async () => {
    const { at, allow, agent } = await maps();
    await allow('allow');
    const claude = await agent();
    const map = await idOf(at.shop);
    await callTool(claude, 'get_outline', { map });
    await put(at.shop, 'Added meanwhile');
    const seen = await callTool(claude, 'get_outline', { map });
    expect(seen.text).toContain('Added meanwhile');

    const before = readdirSync(at.shop, { recursive: true }).sort();
    const bytes = readFileSync(join(at.shop, 'document.json'), 'utf8');
    const parent = /# Shop \{#(t_\w+)/.exec(seen.text)![1]!;
    const tried = await callTool(claude, 'add_topics', {
      baseRev: claude.rev,
      key: 'k',
      parent,
      map,
      topics: [{ text: 'Not here' }],
    });
    expect(tried.isError).toBe(true);
    expect(readdirSync(at.shop, { recursive: true }).sort()).toEqual(before);
    expect(readFileSync(join(at.shop, 'document.json'), 'utf8')).toBe(bytes);
  });
});

describe('following a link', () => {
  it('goes to maps only: no other path, no folder that is not one, no broken map', async () => {
    const { dir, at } = await maps();
    const reader = mapReader(at.overview, () => true);
    const follow = async (href: string) => (await reader.follow(reader.home, href)).kind;
    expect(await follow('Private.mapora')).toBe('map');
    for (const href of [
      join(dir, 'Private.mapora'),
      '..\\Private.mapora',
      `${'../'.repeat(60)}Private.mapora`,
      'Private.mapora/document.json',
      'https://example.com/x.mapora',
      'Nowhere.mapora',
    ]) {
      expect(await follow(href), href).toBe('unreadable');
    }
    // Refused as a link, not merely missing where it would end up.
    expect(await reader.follow(reader.home, `${'../'.repeat(60)}Private.mapora`)).toEqual(
      {
        kind: 'unreadable',
        why: 'its link does not lead to a map',
      },
    );
    const file = join(at.private, 'document.json');
    const doc = JSON.parse(readFileSync(file, 'utf8')) as {
      topics: { parent: unknown }[];
    };
    for (const broken of [
      '{',
      '{"id":1}',
      JSON.stringify({ ...doc, topics: [...doc.topics, ...doc.topics] }),
    ]) {
      writeFileSync(file, broken);
      expect(await follow('Private.mapora')).toBe('unreadable');
    }
  });

  it('knows a map by where it really is, whatever link in the file system leads there', async () => {
    const { dir, at, allow, agent } = await maps();
    await allow('allow');
    // An allowed folder swapped for a way to a map nobody allowed.
    renameSync(at.private, `${at.private}.old`);
    symlinkSync(at.unlinked, at.private, 'junction');
    const { open, closed } = await listed(await agent());
    expect(open?.sort()).toEqual(['Login', 'Shop']);
    expect(closed).toEqual(['Private']);
    expect(dir).toBeTruthy();
  });

  it('says a copy is a copy: one id means one map', async () => {
    const { at } = await maps();
    cpSync(at.private, join(dirname(at.private), 'Twin.mapora'), { recursive: true });
    await put(at.overview, 'Twin', 'Twin.mapora');
    const { document } = await openContainer(new NodeFileStore(at.overview));
    const { maps: found, closed } = await walkLinked(
      document,
      mapReader(at.overview, () => true),
    );
    expect(found).toHaveLength(3);
    expect(closed.map((c) => c.why)).toEqual(['it is a copy of another of these maps']);
  });
});
