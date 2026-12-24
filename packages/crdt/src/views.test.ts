/**
 * Saved views through the CRDT: byte-for-byte duality, and two devices
 * saving different views at once keeping both - one entry per view.
 */
import { describe, expect, it } from 'vitest';
import {
  apply,
  diffToEffects,
  serialiseDocument,
  syntheticDocument,
  type ActorRef,
  type Instant,
  type TagId,
} from '@mapora/core';
import { loroFactory } from './loro.ts';

const CTX = {
  actor: 'user:local' as ActorRef,
  at: '2026-11-03T10:00:00.000Z' as Instant,
};
const DOC = syntheticDocument({ topics: 3 });

describe('saved views through the CRDT', () => {
  it('project exactly the document, made and forgotten', () => {
    const crdt = loroFactory.fromDocument('1', DOC);
    const made = apply(
      DOC,
      [
        {
          op: 'defineView',
          id: 'open',
          view: { name: 'Open', filter: { progress: 'open', tags: ['x' as TagId] } },
        },
      ],
      CTX,
    );
    if (!made.ok) throw new Error(made.error.message);
    crdt.applyEffects(diffToEffects(DOC, made.document));
    expect(serialiseDocument(crdt.project())).toBe(serialiseDocument(made.document));
    expect(
      serialiseDocument(loroFactory.fromDocument('2', made.document).project()),
    ).toBe(serialiseDocument(made.document));
    const gone = apply(made.document, made.inverse, CTX);
    if (!gone.ok) throw new Error(gone.error.message);
    crdt.applyEffects(diffToEffects(made.document, gone.document));
    expect(crdt.project().views).toBeUndefined();
  });

  it('keep both when two devices save different views at once', () => {
    const a = loroFactory.fromDocument('1', DOC);
    const b = loroFactory.join('2', a.exportSnapshot());
    a.applyEffects([
      {
        e: 'setView',
        id: 'overdue',
        view: { name: 'Overdue', filter: { due: 'overdue' } },
      },
    ]);
    b.applyEffects([
      { e: 'setView', id: 'risks', view: { name: 'Risks', filter: { types: ['risk'] } } },
    ]);
    b.importBytes(a.exportSince(undefined));
    a.importBytes(b.exportSince(undefined));
    expect(Object.keys(a.project().views ?? {}).sort()).toEqual(['overdue', 'risks']);
    expect(serialiseDocument(a.project())).toBe(serialiseDocument(b.project()));
  });
});
