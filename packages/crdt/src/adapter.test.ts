/**
 * The Loro adapter's lookup index and its "fresh node" rule - the two things
 * that took seeding a 1,000-topic document from 68 s to ~0.13 s. Both are
 * caches of facts the tree already holds, so what is tested is that they
 * never answer differently from the tree, and never change how a merge
 * resolves.
 */
import { describe, expect, it } from 'vitest';
import {
  serialiseDocument,
  syntheticDocument,
  type NodeData,
  type TopicId,
} from '@mapora/core';
import { loroFactory } from './loro.ts';
import type { CrdtDocument } from './port.ts';

/** Operations recorded so far, summed over every peer. */
function opCount(replica: CrdtDocument): number {
  const vector = replica.version() as unknown as { toJSON(): Map<string, number> };
  return [...vector.toJSON().values()].reduce((sum, n) => sum + n, 0);
}

function sync(a: CrdtDocument, b: CrdtDocument): void {
  b.importBytes(a.exportSince(undefined));
  a.importBytes(b.exportSince(undefined));
}

const SEED = syntheticDocument({ topics: 7, branching: 3 });
const ROOT = SEED.root;
const X = 't_0000000000000000000000x000' as TopicId;
const text = (t: string): NodeData => ({ text: [{ t }], type: 'topic' }) as NodeData;

describe('the lookup index', () => {
  it('stops finding a topic once it is deleted, and finds it again when re-created', () => {
    const replica = loroFactory.fromDocument('1', SEED);
    replica.createChild(X, ROOT, 0);
    replica.setData(X, text('first'));
    replica.commit();

    replica.remove(X);
    replica.commit();
    // The index still holds X's old node; the check against the tree must
    // catch that it is deleted, rather than writing to a dead node.
    expect(() => replica.setData(X, text('ghost'))).toThrow(/no live topic/);

    replica.createChild(X, ROOT, 0); // a restore: same id, new node
    replica.setData(X, text('second'));
    replica.commit();
    const topic = replica.project().topics.find((t) => t.id === X);
    expect(topic?.text).toEqual([{ t: 'second' }]);
  });

  it('finds topics another replica created, after an import', () => {
    const a = loroFactory.fromDocument('1', SEED);
    const b = loroFactory.join('2', a.exportSnapshot());
    a.createChild(X, ROOT, 0);
    a.setData(X, text('made on a'));
    a.commit();
    sync(a, b);

    b.setData(X, text('edited on b')); // X was never in b's index
    b.commit();
    sync(a, b);
    expect(serialiseDocument(a.project())).toBe(serialiseDocument(b.project()));
    expect(a.project().topics.find((t) => t.id === X)?.text).toEqual([
      { t: 'edited on b' },
    ]);
  });

  // Two replicas re-creating the same id concurrently - both undoing the same
  // delete - leaves two live nodes with one topic id after they merge. The
  // scan sent every replica's edit to the same one (first in tree order). An
  // index that kept "the node I made" would send each replica's edit to its
  // own copy: still convergent, but a different result.
  it('after a merge, sends every replica to the same node a duplicated id names', () => {
    const a = loroFactory.fromDocument('1', SEED);
    const b = loroFactory.join('2', a.exportSnapshot());
    a.createChild(X, ROOT, 0);
    a.setData(X, text('original'));
    a.commit();
    b.createChild(X, ROOT, 0);
    b.setData(X, text('original'));
    b.commit();
    sync(a, b);

    a.setData(X, text('edited on a'));
    a.commit();
    b.setData(X, text('edited on b'));
    b.commit();
    sync(a, b);

    const copies = a.project().topics.filter((t) => t.id === X);
    expect(copies).toHaveLength(2);
    // One copy took both edits (last writer wins); the other was never aimed at.
    expect(copies.filter((t) => t.text[0]?.t === 'original')).toHaveLength(1);
    expect(serialiseDocument(a.project())).toBe(serialiseDocument(b.project()));
  });
});

describe('the fresh-node rule', () => {
  it('writes no deletes for the fields a brand-new node lacks', () => {
    const replica = loroFactory.fromDocument('1', SEED);
    const before = opCount(replica);
    replica.createChild(X, ROOT, 0);
    replica.setData(X, text('new'));
    replica.commit();
    // create + its id + text + type. Not the ten absent fields as deletes.
    expect(opCount(replica) - before).toBe(4);
  });

  // Once another replica may hold the node, a delete of a locally absent key
  // can meet a concurrent set of it, and dropping the delete would change how
  // that merge resolves. So from here on, every absent field is deleted, as
  // it always was.
  it('deletes absent fields again once the node may be shared', () => {
    for (const share of ['commit', 'export'] as const) {
      const replica = loroFactory.fromDocument('1', SEED);
      replica.createChild(X, ROOT, 0);
      replica.setData(X, text('new'));
      if (share === 'commit') replica.commit();
      else replica.exportSince(undefined);

      const before = opCount(replica);
      replica.setData(X, text('edited'));
      replica.commit();
      // text changed (type did not, and Loro records nothing for a set that
      // changes nothing - measured), plus the fifteen other fields deleted.
      expect(opCount(replica) - before, `after ${share}`).toBe(16);
    }
  });

  it('seeds a whole document without a delete per absent field', () => {
    const n = 300;
    const replica = loroFactory.fromDocument('1', syntheticDocument({ topics: n }));
    // Per topic: create, id, text, type - about 4. Deleting the absent fields
    // as well made it about 14.
    expect(opCount(replica) / n).toBeLessThan(5);
  });
});
