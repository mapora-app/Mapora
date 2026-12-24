import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type TopicId,
} from '@mapora/core';
import { selectionAfterDelete, shiftAmongSiblings } from './siblings.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-27T10:00:00.000Z' as Instant };

/** A root with three children, each named by its letter, and one grandchild under B. */
function abc(): { doc: MaporaDocument; id: (name: string) => TopicId } {
  let doc = syntheticDocument({ topics: 1 });
  const root = doc.topics[0]!.id;
  const ids = new Map<string, TopicId>();
  for (const [name, parent] of [
    ['A', 'root'],
    ['B', 'root'],
    ['C', 'root'],
    ['B1', 'B'],
  ] as const) {
    const id = `t-${name.toLowerCase()}` as TopicId;
    const result = apply(
      doc,
      [
        {
          op: 'createTopic',
          id,
          parent: parent === 'root' ? root : ids.get(parent)!,
          index: 99,
          patch: { text: [{ t: name }] },
        },
      ],
      CTX,
    );
    if (!result.ok) throw new Error(result.error.message);
    doc = result.document;
    ids.set(name, id);
  }
  return { doc, id: (name) => (name === 'root' ? root : ids.get(name)!) };
}

/** The names of `parent`'s children, in order. */
function names(doc: MaporaDocument, parent: TopicId): string[] {
  return doc.topics
    .filter((t) => t.parent === parent)
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .map((t) => t.text.map((r) => r.t).join(''));
}

function run(
  doc: MaporaDocument,
  ops: ReturnType<typeof shiftAmongSiblings>,
): MaporaDocument {
  const result = apply(doc, ops, CTX);
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

describe('Alt+Up and Alt+Down', () => {
  it('move a topic one place along its siblings, taking its branch along', () => {
    const { doc, id } = abc();
    const up = run(doc, shiftAmongSiblings(doc, id('B'), -1));
    expect(names(up, id('root'))).toEqual(['B', 'A', 'C']);
    const down = run(doc, shiftAmongSiblings(doc, id('B'), 1));
    expect(names(down, id('root'))).toEqual(['A', 'C', 'B']);
    expect(names(down, id('B'))).toEqual(['B1']);
  });

  it('do nothing at either end, or on the root', () => {
    const { doc, id } = abc();
    expect(shiftAmongSiblings(doc, id('A'), -1)).toEqual([]);
    expect(shiftAmongSiblings(doc, id('C'), 1)).toEqual([]);
    expect(shiftAmongSiblings(doc, id('B1'), 1)).toEqual([]);
    expect(shiftAmongSiblings(doc, id('root'), 1)).toEqual([]);
  });

  it('walk a topic from one end to the other and back', () => {
    const { doc, id } = abc();
    let moved = doc;
    for (let i = 0; i < 2; i++) moved = run(moved, shiftAmongSiblings(moved, id('A'), 1));
    expect(names(moved, id('root'))).toEqual(['B', 'C', 'A']);
    for (let i = 0; i < 2; i++)
      moved = run(moved, shiftAmongSiblings(moved, id('A'), -1));
    expect(names(moved, id('root'))).toEqual(['A', 'B', 'C']);
  });
});

describe('after a delete', () => {
  it('selects the next sibling, else the one before, else the parent', () => {
    const { doc, id } = abc();
    expect(selectionAfterDelete(doc, id('A'))).toBe(id('B'));
    expect(selectionAfterDelete(doc, id('B'))).toBe(id('C'));
    expect(selectionAfterDelete(doc, id('C'))).toBe(id('B'));
    expect(selectionAfterDelete(doc, id('B1'))).toBe(id('B'));
    expect(selectionAfterDelete(doc, id('root'))).toBeUndefined();
  });
});
