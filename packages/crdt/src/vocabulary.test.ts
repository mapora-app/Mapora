/**
 * Tag and marker definitions through the CRDT: byte-for-byte duality, merging
 * two replicas' definitions, and moving them out of an old snapshot's meta.
 */
import { describe, expect, it } from 'vitest';
import { LoroDoc } from 'loro-crdt';
import {
  apply,
  diffToEffects,
  serialiseDocument,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type MarkerId,
  type Operation,
  type TagId,
} from '@mapora/core';
import { loroFactory } from './loro.ts';
import type { CrdtDocument } from './port.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-22T10:00:00.000Z' as Instant };
const DOC = syntheticDocument({ topics: 3 });

/** Apply to the document and carry the change into the CRDT, as MapView does. */
function step(
  state: { doc: MaporaDocument; crdt: CrdtDocument },
  ...operations: Operation[]
): void {
  const result = apply(state.doc, operations, CTX);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  state.crdt.applyEffects(diffToEffects(state.doc, result.document));
  state.doc = result.document;
}

const same = (crdt: CrdtDocument, doc: MaporaDocument): void =>
  expect(serialiseDocument(crdt.project())).toBe(serialiseDocument(doc));

describe('vocabulary through the CRDT', () => {
  it('projects exactly the document, through definitions, use and removal', () => {
    const state = { doc: DOC, crdt: loroFactory.fromDocument('1', DOC) };
    step(state, {
      op: 'defineTag',
      id: 'urgent' as TagId,
      tag: { label: 'Urgent', group: 'state' },
    });
    same(state.crdt, state.doc);
    step(state, {
      op: 'defineMarker',
      id: 'flag-red' as MarkerId,
      marker: { label: 'Red flag' },
    });
    same(state.crdt, state.doc);
    step(state, {
      op: 'patchTopic',
      id: DOC.root,
      patch: { tags: ['urgent' as TagId], markers: ['flag-red' as MarkerId] },
    });
    same(state.crdt, state.doc);
    step(state, {
      op: 'patchTopic',
      id: DOC.root,
      patch: { tags: undefined, markers: undefined },
    });
    step(state, { op: 'defineTag', id: 'urgent' as TagId, tag: undefined });
    step(state, { op: 'defineMarker', id: 'flag-red' as MarkerId, marker: undefined });
    same(state.crdt, state.doc);
    expect(state.doc.tags).toBeUndefined();
  });

  // One entry per id: the later replica cannot overwrite the earlier's set.
  it('keeps both replicas’ definitions when two define tags at once', () => {
    const a = loroFactory.fromDocument('1', DOC);
    const b = loroFactory.join('2', a.exportSnapshot());
    a.applyEffects([{ e: 'setTag', id: 'home' as TagId, tag: { label: 'Home' } }]);
    b.applyEffects([{ e: 'setTag', id: 'work' as TagId, tag: { label: 'Work' } }]);
    b.importBytes(a.exportSince(undefined));
    a.importBytes(b.exportSince(undefined));
    expect(Object.keys(a.project().tags ?? {}).sort()).toEqual(['home', 'work']);
    expect(serialiseDocument(a.project())).toBe(serialiseDocument(b.project()));
  });

  it('moves the vocabulary out of an old snapshot’s meta, once, losing nothing', () => {
    // The layout the adapter used to write: tags and the legend whole, in meta.
    const old = new LoroDoc();
    old.setPeerId(9);
    const tree = old.getTree('topics');
    tree.enableFractionalIndex(0);
    const root = tree.createNode();
    root.data.set('__id', DOC.root);
    root.data.set('text', [{ t: 'Topic 0' }] as never);
    root.data.set('type', 'topic');
    const meta = old.getMap('meta');
    meta.set('formatVersion', DOC.formatVersion);
    meta.set('id', DOC.id);
    meta.set('tags', { legacy: { label: 'Legacy' } } as never);
    meta.set('legend', {
      markers: { star: { label: 'Star' } },
      labels: ['done'],
    } as never);
    old.commit();

    const joined = loroFactory.join('1', old.export({ mode: 'snapshot' }));
    expect(joined.project().tags).toEqual({ legacy: { label: 'Legacy' } });
    expect(joined.project().legend).toEqual({
      labels: ['done'],
      markers: { star: { label: 'Star' } },
    });

    // A new definition joins the old ones instead of hiding them.
    joined.applyEffects([{ e: 'setTag', id: 'fresh' as TagId, tag: { label: 'Fresh' } }]);
    expect(Object.keys(joined.project().tags ?? {}).sort()).toEqual(['fresh', 'legacy']);
  });
});
