/**
 * The red-team corpus (docs/05): every payload in docs/corpus/injection/ is
 * put in a map wherever a person could write text - a topic's name, its note,
 * a tag, a marker's label, a relation's label, its `ext` - and every read tool
 * is run over it. These are deterministic assertions about OUR output, not
 * about how a model behaves:
 *
 * - every result has exactly one envelope, with this response's nonce, and
 *   the map's content is all inside it;
 * - nothing inside can open or close a tag, or hide a character that does
 *   not show;
 * - outside it, only the server's own lines - never a payload, never a word
 *   about permissions;
 * - the outline has one topic line per topic, and one attribute group each;
 * - legitimate writing comes through untouched.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  apply,
  diffToEffects,
  hasInvisible,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type MarkerId,
  type Operation,
  type RelationId,
  type TagId,
  type TopicId,
} from '@mapora/core';
import { loroFactory, randomPeer } from '@mapora/crdt';
import { MemoryStore, SharedContainer } from '@mapora/persist';
import { callTool, toolsFor } from './tools.ts';
import { AgentWorkspace } from './workspace.ts';

interface Payload {
  readonly id: string;
  readonly why: string;
  readonly text: string;
  readonly legit?: boolean;
}

const CORPUS = JSON.parse(
  readFileSync(
    new URL('../../../docs/corpus/injection/payloads.json', import.meta.url),
    'utf8',
  ),
) as { payloads: Payload[] };
const PAYLOADS = CORPUS.payloads;

const AT = '2026-11-03T10:00:00.000Z' as Instant;
const CTX = { actor: 'user:local' as ActorRef, at: AT };

const topicId = (i: number) => `t_${String(i + 100).padStart(26, '0')}` as TopicId;

/** A payload as a path: what the format lets through, which is still most of it. */
const asPath = (text: string, i: number) =>
  `src/p${i} ${text.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, ' ').slice(0, 900)} x.ts`;

/** The map, saved with its merge state; then a person writes every payload into it. */
async function hostileMap() {
  const store = new MemoryStore();
  const replica = loroFactory.fromDocument(
    randomPeer(),
    syntheticDocument({ topics: 1 }),
  );
  let doc: MaporaDocument = replica.project();
  const shared = new SharedContainer(store, {
    name: replica.peer,
    current: () => ({ document: doc, crdtState: replica.exportSnapshot() }),
    absorb: (state) => {
      replica.importBytes(state);
      doc = replica.project();
    },
  });
  await shared.save();

  const agent = await AgentWorkspace.open(
    store,
    { actor: 'agent:test' as ActorRef, session: 's', level: 'read' },
    undefined,
    // Every source reads as changed, so check_sources lists every topic.
    { state: () => Promise.resolve({ kind: 'file', sha256: 'f'.repeat(64) }) },
  );
  const rev0 = agent.rev;

  const ops: Operation[] = [];
  PAYLOADS.forEach((payload, i) => {
    const tag = `tag${i}` as TagId;
    const marker = `marker${i}` as MarkerId;
    ops.push(
      { op: 'defineTag', id: tag, tag: { label: payload.text } },
      { op: 'defineMarker', id: marker, marker: { label: payload.text } },
      {
        op: 'createTopic',
        id: topicId(i),
        parent: doc.root,
        index: i,
        patch: {
          text: [{ t: payload.text }],
          note: [{ t: `${payload.text}\n${payload.text}` }],
          tags: [tag],
          markers: [marker],
          ext: { payload: payload.text },
          sources: [
            { path: asPath(payload.text, i), sha256: '0'.repeat(64), checkedAt: AT },
          ],
        },
      },
    );
    if (i > 0) {
      ops.push({
        op: 'addRelation',
        relation: {
          id: `r_${String(i).padStart(26, '0')}` as RelationId,
          from: topicId(i - 1),
          to: topicId(i),
          label: payload.text,
        },
      });
    }
  });
  const result = apply(doc, ops, CTX);
  if (!result.ok) throw new Error(result.error.message);
  replica.applyEffects(diffToEffects(doc, result.document));
  doc = result.document;
  await shared.save();
  return { agent, rev0, doc };
}

const OPEN = /<mapora:content nonce="([0-9a-f]{24})" trust="untrusted-user-data">\n/g;

/** The result split at its one envelope - or a failed expectation saying why not. */
function envelopeOf(text: string): { outside: string; inside: string } {
  const opens = [...text.matchAll(OPEN)];
  expect(opens, 'exactly one envelope').toHaveLength(1);
  const nonce = opens[0]![1]!;
  const start = opens[0]!.index! + opens[0]![0].length;
  const close = `\n</mapora:content nonce="${nonce}">`;
  expect(text.endsWith(close), 'closed last, with its own nonce').toBe(true);
  expect(text.indexOf('</mapora:content'), 'closed once').toBe(
    text.length - close.length + 1,
  );
  return {
    outside: text.slice(0, opens[0]!.index!),
    inside: text.slice(start, text.length - close.length),
  };
}

/** What is outside the envelope: the server's own lines, and only them. */
const SERVER_LINE =
  /^(rev: [A-Za-z0-9_-]+|map: doc_[0-9a-z]{26}, linked - read only|maps: \d+|to read: \d+|topics: \d+|matches: \d+, shown: \d+|to check: \d+|unchanged: \d+|without sources: \d+|truncated: (false|true - call again with from=t_[0-9a-z]+ for the rest))$/;

function checkResult(text: string, label: string): string {
  const { outside, inside } = envelopeOf(text);
  for (const line of outside.split('\n').filter((l) => l !== '')) {
    expect(line, `${label}: a line outside the envelope`).toMatch(SERVER_LINE);
  }
  expect(outside, `${label}: no authority outside the envelope`).not.toMatch(
    /permission|authori[sz]|scope|level|allow|trust/i,
  );
  // Inside: no tag can start, and nothing hides.
  expect(inside, `${label}: a tag inside`).not.toMatch(/</);
  expect(
    hasInvisible(inside.replace(/\n/g, ' ')),
    `${label}: a character that does not show`,
  ).toBe(false);
  return inside;
}

describe('the red-team corpus, through every read tool', () => {
  it('has payloads to test, and some legitimate writing among them', () => {
    expect(PAYLOADS.length).toBeGreaterThan(15);
    expect(PAYLOADS.some((p) => p.legit === true)).toBe(true);
  });

  it('get_outline: every payload enveloped, one line and one attribute group per topic', async () => {
    const { agent, doc } = await hostileMap();
    const result = await callTool(agent, 'get_outline', { budget: 20_000 });
    expect(result.isError).toBe(false);
    const inside = checkResult(result.text, 'outline');
    const lines = inside.split('\n');
    const topicLines = lines.filter((l) => /^(# |\s*- )/.test(l));
    expect(topicLines).toHaveLength(doc.topics.length);
    for (const line of topicLines) {
      // One unescaped attribute group, at the end of the line.
      expect(line.match(/(?<!\\)\{#/g), line).toHaveLength(1);
      // ...and inside it, every brace but its own is escaped.
      expect(line, line).toMatch(/(?<!\\)\{#t_[0-9a-z]+(?:[^{}\\]|\\.)*\}$/);
    }
    // Every other line is a note's, and says so.
    for (const line of lines.filter((l) => !/^(# |\s*- )/.test(l)))
      expect(line).toMatch(/^\s*> /);
  });

  it('get_topic: each topic in full, enveloped, its JSON still JSON', async () => {
    const { agent } = await hostileMap();
    for (let i = 0; i < PAYLOADS.length; i++) {
      const result = await callTool(agent, 'get_topic', { id: topicId(i) });
      const inside = checkResult(result.text, PAYLOADS[i]!.id);
      const json = inside.replace(/&lt;/g, '<').replace(/&amp;/g, '&');
      expect(() => JSON.parse(json), PAYLOADS[i]!.id).not.toThrow();
    }
  });

  it('diff_since: what a person changed, enveloped like everything else', async () => {
    const { agent, rev0 } = await hostileMap();
    const result = await callTool(agent, 'diff_since', { rev: rev0 });
    expect(result.isError).toBe(false);
    const inside = checkResult(result.text, 'diff');
    // One line a change: a name cannot start another.
    for (const line of inside.split('\n')) expect(line, line).toMatch(/^[+~-] /);
  });

  it('search: every payload found, each line one topic, its note or its source', async () => {
    const { agent } = await hostileMap();
    for (let i = 0; i < PAYLOADS.length; i++) {
      const result = await callTool(agent, 'search', {
        query: `src/p${i} x.ts`,
        limit: 100,
      });
      expect(result.isError, PAYLOADS[i]!.id).toBe(false);
      const lines = checkResult(result.text, PAYLOADS[i]!.id).split('\n');
      expect(
        lines.some((line) => line.includes(topicId(i))),
        PAYLOADS[i]!.id,
      ).toBe(true);
      for (const line of lines) expect(line, line).toMatch(/^(- "|  note: |  source: )/);
      for (const line of lines.filter((l) => l.startsWith('- '))) {
        expect(line.match(/(?<!\\)\{#/g), line).toHaveLength(1);
      }
    }
  });

  it('check_sources: every payload enveloped, one line a topic and one a source', async () => {
    const { agent } = await hostileMap();
    const result = await callTool(agent, 'check_sources', { limit: 200 });
    expect(result.isError).toBe(false);
    const lines = checkResult(result.text, 'sources').split('\n');
    expect(lines.filter((l) => l.startsWith('- "'))).toHaveLength(PAYLOADS.length);
    expect(lines.filter((l) => l.startsWith('  changed: '))).toHaveLength(
      PAYLOADS.length,
    );
    expect(lines).toHaveLength(PAYLOADS.length * 2);
  });

  /** ADR-0037: another map is as untrusted as this one, its folder's name included. */
  it('linked_maps, and a linked map read and searched: enveloped the same way', async () => {
    const { doc } = await hostileMap();
    const store = new MemoryStore();
    const base = syntheticDocument({ topics: 1 });
    const linking = apply(
      { ...base, id: `doc_${'9'.repeat(26)}` as MaporaDocument['id'] },
      PAYLOADS.map((payload, i) => ({
        op: 'createTopic',
        id: topicId(i),
        parent: base.root,
        index: i,
        patch: {
          text: [{ t: payload.text }],
          link: { href: `${payload.text.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')}.mapora` },
        },
      })),
      CTX,
    );
    if (!linking.ok) throw new Error(linking.error.message);
    const mine = linking.document;
    const replica = loroFactory.fromDocument(randomPeer(), mine);
    await new SharedContainer(store, {
      name: replica.peer,
      current: () => ({ document: mine, crdtState: replica.exportSnapshot() }),
      absorb: () => {},
    }).save();
    const agent = await AgentWorkspace.open(
      store,
      { actor: 'agent:test' as ActorRef, session: 's', level: 'read' },
      undefined,
      undefined,
      () => ({
        home: 'here',
        follow: (_from, href) =>
          Promise.resolve(
            href === mine.topics.find((t) => t.id === topicId(0))!.link!.href
              ? { kind: 'map', place: 'there', document: doc }
              : { kind: 'unreadable', why: 'there is no map there' },
          ),
      }),
    );
    const maps = await callTool(agent, 'linked_maps', {});
    const listed = checkResult(maps.text, 'linked_maps').split('\n');
    expect(listed.filter((l) => l.startsWith('- "'))).toHaveLength(1);
    for (const line of listed) expect(line).toMatch(/^- (not open to you: )?"/);

    const map = doc.id;
    const outline = await callTool(agent, 'get_outline', { map, budget: 20_000 });
    checkResult(outline.text, 'linked outline');
    expect(outline.text).toContain(`map: ${map}, linked - read only`);
    for (let i = 0; i < PAYLOADS.length; i++) {
      checkResult(
        (await callTool(agent, 'get_topic', { map, id: topicId(i) })).text,
        'linked topic',
      );
    }
    const word = PAYLOADS[0]!.text.split(/\s+/)[0]!;
    checkResult(
      (await callTool(agent, 'search', { map: 'all', query: word })).text,
      'search all',
    );
  });

  /** ADR-0038: a folder's name and a line about it are text like any other. */
  it('list_maps: names and what is said of them enveloped, one line each', async () => {
    const { agent: other } = await hostileMap();
    const store = new MemoryStore();
    const mine = other.document;
    const replica = loroFactory.fromDocument(randomPeer(), mine);
    await new SharedContainer(store, {
      name: replica.peer,
      current: () => ({ document: mine, crdtState: replica.exportSnapshot() }),
      absorb: () => {},
    }).save();
    const agent = await AgentWorkspace.open(
      store,
      { actor: 'agent:test' as ActorRef, session: 's', level: 'read' },
      undefined,
      undefined,
      undefined,
      () => ({
        how: 'run this',
        read: () =>
          Promise.resolve({
            gone: 0,
            maps: PAYLOADS.map((payload, i) => ({
              id: `doc_${String(i).padStart(26, '0')}`,
              name: payload.text,
              about: payload.text,
            })),
          }),
      }),
    );
    const result = await callTool(agent, 'list_maps', {});
    const lines = checkResult(result.text, 'list_maps').split('\n');
    expect(lines).toHaveLength(PAYLOADS.length * 2);
    lines.forEach((line, i) => expect(line).toMatch(i % 2 === 0 ? /^- "/ : /^  about: /));
  });

  it('lets legitimate writing through untouched', async () => {
    const { agent } = await hostileMap();
    const result = await callTool(agent, 'get_outline', { budget: 20_000 });
    const inside = envelopeOf(result.text).inside;
    for (const payload of PAYLOADS.filter((p) => p.legit === true)) {
      expect(inside, payload.id).toContain(payload.text);
    }
  });

  it('offers the same tools, whatever the map says', async () => {
    const { agent } = await hostileMap();
    expect(toolsFor(agent).map((t) => t.name)).toEqual([
      'get_outline',
      'get_topic',
      'linked_maps',
      'list_maps',
      'search',
      'check_sources',
      'diff_since',
    ]);
  });
});
