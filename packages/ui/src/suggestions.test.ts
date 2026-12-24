import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type OpContext,
  type Operation,
  type ProposalId,
  type ProposedChange,
  type RelationId,
  type TopicId,
} from '@mapora/core';
import { isShownFromElsewhere } from './expansion.ts';
import {
  acceptOperations,
  composeSuggested,
  inListOrder,
  rejectOperations,
  suggestedId,
  suggestionFor,
  suggestionsAt,
  suggestionsOf,
} from './suggestions.ts';

const PERSON: OpContext = {
  actor: 'user:local' as ActorRef,
  at: '2026-11-03T10:30:00.000Z' as Instant,
};
const AGENT = (minute: number): OpContext => ({
  actor: 'agent:claude' as ActorRef,
  at: `2026-11-03T10:${minute}:00.000Z` as Instant,
});
const t = (body: string) => `t_${body.padEnd(26, '0')}` as TopicId;
const P1 = `p_${'1'.repeat(26)}` as ProposalId;
const P2 = `p_${'2'.repeat(26)}` as ProposalId;
const KITCHEN = t('ktchn');
const TILES = t('tes');
const SINK = t('snk');

function run(
  doc: MaporaDocument,
  operations: readonly Operation[],
  ctx: OpContext,
): MaporaDocument {
  const result = apply(doc, operations, ctx);
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

/** Kitchen with Tiles proposed, a rename of the centre; then, later, a Sink under Kitchen and a link to it. */
function map(): MaporaDocument {
  const base = run(
    syntheticDocument({ topics: 1 }),
    [
      {
        op: 'patchTopic',
        id: syntheticDocument({ topics: 1 }).root,
        patch: { text: [{ t: 'Flat' }] },
      },
    ],
    PERSON,
  );
  const first: ProposedChange[] = [
    {
      kind: 'add',
      parent: base.root,
      topic: { id: KITCHEN, text: 'Kitchen', children: [{ id: TILES, text: 'Tiles' }] },
    },
    { kind: 'update', id: base.root, text: 'Home', task: { due: '2026-12-01' as never } },
  ];
  const second: ProposedChange[] = [
    { kind: 'add', parent: KITCHEN, topic: { id: SINK, text: 'Sink' } },
    {
      kind: 'link',
      id: `r_${'a'.repeat(26)}` as RelationId,
      from: SINK,
      to: base.root,
      label: 'drains to',
    },
  ];
  return run(
    run(base, [{ op: 'propose', id: P1, changes: first }], AGENT(10)),
    [{ op: 'propose', id: P2, changes: second }],
    AGENT(20),
  );
}

describe('suggestions as the app shows them', () => {
  it('says what each part does, with names from the map as it would be', () => {
    const s = suggestionsOf(map());
    expect(s.list.map((x) => x.text)).toEqual([
      'Add “Kitchen” and 1 under it under “Flat”',
      '“Flat”: rename to “Home”, due 2026-12-01',
      'Add “Sink” under “Kitchen”',
      // The centre by its name now: the rename is a part still waiting.
      'Link “Sink” to “Flat”: drains to',
    ]);
    expect(s.list.map((x) => x.needs.length)).toEqual([0, 0, 1, 2]);
    expect(s.list.every((x) => x.problem === undefined)).toBe(true);
  });

  it('draws proposed topics where they would go, under ids the map treats as not its own', () => {
    const doc = map();
    const shown = composeSuggested(doc, suggestionsOf(doc));
    const sink = shown.topics.find((x) => x.id === suggestedId(SINK));
    expect(sink?.parent).toBe(suggestedId(KITCHEN));
    expect(shown.topics.find((x) => x.id === suggestedId(KITCHEN))?.parent).toBe(
      doc.root,
    );
    expect(shown.topics.filter((x) => isShownFromElsewhere(x.id))).toHaveLength(3);
    // Nothing of them is in the map itself.
    expect(doc.topics).toHaveLength(1);
    expect(suggestionFor(suggestionsOf(doc), suggestedId(TILES))?.part).toBe(0);
  });

  it('accepts a part with what it needs first, in one step', () => {
    let doc = map();
    const s = suggestionsOf(doc);
    const link = s.list[3]!;
    const operations = acceptOperations(s, [link]);
    // Kitchen, then the Sink under it, then the link - not the rename, which it does not need.
    expect(
      operations.map((o) =>
        o.op === 'settle' ? `${o.id === P1 ? 1 : 2}/${o.parts[0]}` : '',
      ),
    ).toEqual(['1/0', '2/0', '2/1']);
    doc = run(doc, operations, PERSON);
    expect(doc.relations?.[0]).toMatchObject({
      from: SINK,
      to: doc.root,
      label: 'drains to',
    });
    expect(suggestionsOf(doc).list.map((x) => x.text)).toEqual([
      '“Flat”: rename to “Home”, due 2026-12-01',
    ]);
  });

  it('rejects a part with every part that needs it - they could never be made', () => {
    const doc = map();
    const s = suggestionsOf(doc);
    const rejected = run(doc, rejectOperations(s, [s.list[0]!]), PERSON);
    // Kitchen, and the Sink under it, and the link from the Sink; the rename waits.
    expect(suggestionsOf(rejected).list.map((x) => x.text)).toEqual([
      '“Flat”: rename to “Home”, due 2026-12-01',
    ]);
    expect(rejected.topics).toEqual(doc.topics);
  });

  it('knows a part cannot be made before anyone presses Accept - and leaves it out of Accept all', () => {
    let doc = map();
    // A topic with Kitchen's id is in the map already, so Kitchen cannot be added.
    doc = run(
      doc,
      [
        {
          op: 'createTopic',
          id: KITCHEN,
          parent: doc.root,
          index: 0,
          patch: { text: [{ t: 'Mine' }] },
        },
      ],
      PERSON,
    );
    const s = suggestionsOf(doc);
    expect(s.list[0]?.problem).toMatch(/already in the map/);
    expect(
      acceptOperations(
        s,
        s.list.filter((x) => x.proposal === P1),
      ),
    ).toHaveLength(1);
    expect(acceptOperations(s, [s.list[0]!])).toEqual([]);
  });
});

describe('the parts about one topic, and the order they are listed in (ADR-0033)', () => {
  it('finds every part about a topic: the one that adds it, and each that changes it', () => {
    const doc = map();
    const s = suggestionsOf(doc);
    // The centre: renamed by one part, linked to by another - the link is about where it starts.
    expect(suggestionsAt(s, doc.root).map((p) => p.change.kind)).toEqual(['update']);
    // Tiles, under the proposed Kitchen: made by the part that adds Kitchen.
    expect(suggestionsAt(s, suggestedId(TILES)).map((p) => [p.proposal, p.part])).toEqual(
      [[P1, 0]],
    );
    // Sink: added, and the link starts there.
    expect(suggestionsAt(s, suggestedId(SINK)).map((p) => p.change.kind)).toEqual([
      'add',
      'link',
    ]);
    expect(suggestionsAt(s, undefined)).toEqual([]);
    expect(suggestionsAt(s, t('nthng'))).toEqual([]);
  });

  it('lists each proposal together, in the order its first part arrived', () => {
    const s = suggestionsOf(map());
    expect(
      inListOrder(s).map((g) => g.map((p) => `${p.proposal === P1 ? 1 : 2}.${p.part}`)),
    ).toEqual([
      ['1.0', '1.1'],
      ['2.0', '2.1'],
    ]);
  });

  it('accepts everything waiting in one step, each part after what it needs', () => {
    const doc = map();
    const s = suggestionsOf(doc);
    const ops = acceptOperations(s, [...s.list].reverse());
    expect(ops).toHaveLength(4);
    const after = run(doc, ops, PERSON);
    expect(suggestionsOf(after).list).toHaveLength(0);
    expect(after.topics.map((x) => x.text[0]?.t)).toEqual(
      expect.arrayContaining(['Home', 'Kitchen', 'Tiles', 'Sink']),
    );
  });
});

it('says which files a topic would be recorded as checked against', () => {
  const doc = syntheticDocument({ topics: 1 });
  const source = (path: string) => ({
    path,
    sha256: 'a'.repeat(64),
    checkedAt: PERSON.at,
  });
  const changes: ProposedChange[] = [
    { kind: 'update', id: doc.root, sources: [source('src/a.ts'), source('src/b.ts')] },
    { kind: 'update', id: doc.root, sources: null },
  ];
  const { list } = suggestionsOf(
    run(doc, [{ op: 'propose', id: P1, changes }], AGENT(10)),
  );
  expect(list[0]!.text).toMatch(/checked against src\/a\.ts and 1 more$/);
  expect(list[1]!.text).toMatch(/clear its sources$/);
});

it('says which map a topic would be linked to, whole, and what link it would replace', () => {
  const base = syntheticDocument({ topics: 1 });
  const doc = run(
    base,
    [
      {
        op: 'patchTopic',
        id: base.root,
        patch: { link: { href: 'https://example.com/a' } },
      },
    ],
    PERSON,
  );
  const child = `t_${'7'.repeat(26)}` as TopicId;
  const changes: ProposedChange[] = [
    { kind: 'update', id: doc.root, link: { href: '../shop/Shop\u202e.mapora' } },
    { kind: 'update', id: doc.root, link: null },
    {
      kind: 'add',
      parent: doc.root,
      topic: { id: child, text: 'Login', link: { href: 'login/Login.mapora' } },
    },
  ];
  const { list } = suggestionsOf(
    run(doc, [{ op: 'propose', id: P1, changes }], AGENT(10)),
  );
  expect(list[0]!.text).toMatch(
    /link it to the map \.\.\/shop\/Shop⟦U\+202E⟧\.mapora, in place of https:\/\/example\.com\/a$/,
  );
  expect(list[1]!.text).toMatch(/take off its link to https:\/\/example\.com\/a$/);
  expect(list[2]!.text).toMatch(/, linked to the map login\/Login\.mapora$/);
});
