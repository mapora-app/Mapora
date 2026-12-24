/**
 * Defining tags and markers - the vocabulary topics choose from - as
 * operations, so a new map can have tags and markers at all.
 */
import { describe, expect, it } from 'vitest';
import type { ActorRef, MaporaDocument, Instant, MarkerId, TagId } from '@mapora/schema';
import { emptyHistory, record, undoLast } from './history.ts';
import { apply, type Operation } from './operations.ts';
import { serialiseDocument } from './serialise.ts';
import { syntheticDocument } from './synthetic.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-22T10:00:00.000Z' as Instant };
const URGENT = 'urgent' as TagId;
const FLAG = 'flag-red' as MarkerId;

function run(doc: MaporaDocument, ...operations: Operation[]): MaporaDocument {
  const result = apply(doc, operations, CTX);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.document;
}

const DOC = syntheticDocument({ topics: 3 });

describe('the vocabulary', () => {
  it('defines a tag and a marker, and topics can then carry them', () => {
    const doc = run(
      DOC,
      { op: 'defineTag', id: URGENT, tag: { label: 'Urgent' } },
      {
        op: 'defineMarker',
        id: FLAG,
        marker: { label: 'Red flag', icon: 'urn:mindjet:FlagRed' },
      },
      { op: 'patchTopic', id: DOC.root, patch: { tags: [URGENT], markers: [FLAG] } },
    );
    expect(doc.tags).toEqual({ urgent: { label: 'Urgent' } });
    expect(doc.legend?.markers?.['flag-red']?.label).toBe('Red flag');
    expect(doc.topics.find((t) => t.id === DOC.root)?.markers).toEqual([FLAG]);
  });

  it('undoes a definition back to no field at all, not an empty one', () => {
    let doc = DOC;
    let history = emptyHistory;
    for (const operation of [
      { op: 'defineTag', id: URGENT, tag: { label: 'Urgent' } },
      { op: 'defineMarker', id: FLAG, marker: { label: 'Red flag' } },
    ] as Operation[]) {
      const result = apply(doc, [operation], CTX);
      if (!result.ok) throw new Error(result.error.message);
      doc = result.document;
      history = record(history, [operation], result.inverse, CTX);
    }
    for (let i = 0; i < 2; i++) {
      const undone = undoLast(doc, history, CTX.actor, CTX);
      if (!undone.ok) throw new Error(undone.error.message);
      doc = undone.document;
      history = undone.history;
    }
    expect(doc.tags).toBeUndefined();
    expect(doc.legend).toBeUndefined();
  });

  it('refuses to remove a tag or a marker a topic still carries', () => {
    const doc = run(
      DOC,
      { op: 'defineTag', id: URGENT, tag: { label: 'Urgent' } },
      { op: 'defineMarker', id: FLAG, marker: { label: 'Red flag' } },
      { op: 'patchTopic', id: DOC.root, patch: { tags: [URGENT], markers: [FLAG] } },
    );
    const tag = apply(doc, [{ op: 'defineTag', id: URGENT, tag: undefined }], CTX);
    expect(tag.ok).toBe(false);
    // The LAST marker in the legend: the reference invariant alone would not
    // catch this one, because with no markers left it is not checked at all.
    const marker = apply(doc, [{ op: 'defineMarker', id: FLAG, marker: undefined }], CTX);
    expect(marker.ok).toBe(false);
  });

  // A document holding an empty `tags: {}` must not lose it to an edit that
  // has nothing to do with tags - its file would change for no reason.
  it('leaves the vocabulary exactly as it was when no definition changes', () => {
    const odd = { ...DOC, tags: {} } as MaporaDocument;
    const after = run(odd, {
      op: 'patchTopic',
      id: DOC.root,
      patch: { text: [{ t: 'renamed' }] },
    });
    expect(after.tags).toEqual({});
    expect(serialiseDocument(after)).toMatch(/"tags":\s*\{\s*\}/);
  });
});
