import { describe, expect, it } from 'vitest';
import {
  apply,
  findViolations,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Operation,
  type RelationId,
  type TopicId,
} from '@mapora/core';
import { horizontalLayout } from '@mapora/layout';
import {
  composeShown,
  isShownFromElsewhere,
  shownId,
  shownOrigin,
  type Expansion,
} from './expansion.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-02T10:00:00.000Z' as Instant };

function build(doc: MaporaDocument, operations: Operation[]): MaporaDocument {
  const result = apply(doc, operations, CTX);
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

const H = 'h' as TopicId;
const OWN = 'own' as TopicId;
/** Home: a topic H that links to Health, with a subtopic of its own. */
const home = (() => {
  const base = syntheticDocument({ topics: 1 });
  return build(base, [
    {
      op: 'createTopic',
      id: H,
      parent: base.root,
      index: 0,
      patch: { text: [{ t: 'Health' }], link: { href: 'Health.mapora' } },
    },
    { op: 'createTopic', id: OWN, parent: H, index: 0, patch: { text: [{ t: 'Own' }] } },
  ]);
})();

/** Health: A (tagged, linking on, with A1 under it) and B, and a link from A to B. */
const health = (() => {
  const base = syntheticDocument({ topics: 1 });
  return build(base, [
    { op: 'defineTag', id: 'todo' as never, tag: { label: 'To do' } },
    {
      op: 'createTopic',
      id: 'a' as TopicId,
      parent: base.root,
      index: 0,
      patch: {
        text: [{ t: 'A' }],
        tags: ['todo' as never],
        link: { href: 'Deeper.mapora' },
        image: { sha256: 'c'.repeat(64), type: 'image/png', width: 40, height: 20 },
        attachments: [
          { name: 'Plan.pdf', sha256: 'd'.repeat(64), type: 'application/pdf', size: 3 },
        ],
      },
    },
    {
      op: 'createTopic',
      id: 'b' as TopicId,
      parent: base.root,
      index: 1,
      patch: { text: [{ t: 'B' }] },
    },
    {
      op: 'createTopic',
      id: 'a1' as TopicId,
      parent: 'a' as TopicId,
      index: 0,
      patch: { text: [{ t: 'A1' }] },
    },
    {
      op: 'addRelation',
      relation: {
        id: 'r' as RelationId,
        from: 'a' as TopicId,
        to: 'b' as TopicId,
        label: 'feeds',
      },
    },
    {
      op: 'addRelation',
      relation: {
        id: 'r0' as RelationId,
        from: base.root,
        to: 'b' as TopicId,
        label: 'centre',
      },
    },
  ]);
})();

const shown = (folds?: ReadonlySet<string>) =>
  composeShown(
    home,
    new Map<TopicId, Expansion>([[H, { href: 'Health.mapora', document: health }]]),
    folds,
  );
const byId = (doc: MaporaDocument, id: string) => doc.topics.find((t) => t.id === id);

describe('a linked map shown in place', () => {
  it("puts that map's topics under the linking topic, after its own", () => {
    const doc = shown();
    expect(byId(doc, 'h::a')?.parent).toBe(H);
    expect(byId(doc, 'h::b')?.parent).toBe(H);
    expect(byId(doc, 'h::a1')?.parent).toBe('h::a');
    // The other map's central topic is the linking topic itself: not shown twice.
    expect(byId(doc, shownId(H, health.root))).toBeUndefined();
    const layout = horizontalLayout(doc);
    const under = [...layout.nodes.values()]
      .filter((n) => n.parent === H)
      .sort((a, b) => a.y - b.y)
      .map((n) => n.id);
    expect(under).toEqual([OWN, 'h::a', 'h::b']);
  });

  it("keeps that map's tags and relations, renamed so they cannot meet this map's", () => {
    const doc = shown();
    expect(byId(doc, 'h::a')?.tags).toEqual(['h::todo']);
    expect(doc.tags?.['h::todo']).toEqual({ label: 'To do' });
    expect(doc.relations?.map((r) => [r.id, r.from, r.to])).toEqual([
      ['h::r', 'h::a', 'h::b'],
    ]);
    // Still a whole, consistent map to lay out and draw.
    expect(findViolations(doc)).toEqual([]);
  });

  it('leaves its links off: they are paths from its folder, not this one', () => {
    expect(byId(shown(), 'h::a')?.link).toBeUndefined();
  });

  it('leaves its picture and attachments off: they are files in its folder', () => {
    expect(byId(shown(), 'h::a')?.image).toBeUndefined();
    expect(byId(shown(), 'h::a')?.attachments).toBeUndefined();
  });

  it('folds and unfolds its topics here without touching that map', () => {
    expect(byId(shown(new Set(['h::a'])), 'h::a')?.collapsed).toBe(true);
    expect(byId(health, 'a')?.collapsed).toBeUndefined();
    const folded = {
      ...health,
      topics: health.topics.map((t) => (t.id === 'a' ? { ...t, collapsed: true } : t)),
    };
    const composed = composeShown(
      home,
      new Map([[H, { href: 'Health.mapora', document: folded }]]),
      new Set(['h::a']),
    );
    expect(byId(composed, 'h::a')?.collapsed).toBeUndefined();
  });

  it('is the map itself when nothing is shown - or when the link has since changed', () => {
    expect(composeShown(home, new Map())).toBe(home);
    const moved = composeShown(
      home,
      new Map([[H, { href: 'Elsewhere.mapora', document: health }]]),
    );
    expect(moved).toBe(home);
  });

  it('can say where a shown topic came from', () => {
    expect(isShownFromElsewhere('h::a1')).toBe(true);
    expect(isShownFromElsewhere(H)).toBe(false);
    expect(shownOrigin('h::a1')).toEqual({ from: H, id: 'a1' });
    expect(shownOrigin(H)).toBeUndefined();
  });
});
