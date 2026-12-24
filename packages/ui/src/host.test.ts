import { describe, expect, it } from 'vitest';
import {
  findViolations,
  isDocumentId,
  syntheticDocument,
  type ActorRef,
  type Instant,
} from '@mapora/core';
import { blankMap } from './host.ts';

const ACTOR = 'user:me' as ActorRef;
const AT = '2026-11-03T10:00:00.000Z' as Instant;

describe('blankMap', () => {
  it('gives every new map a document id and a central-topic id of its own', () => {
    const first = blankMap(ACTOR, AT);
    const second = blankMap(ACTOR, AT);
    expect(second.id).not.toBe(first.id);
    expect(second.root).not.toBe(first.root);
    // Not the benchmark map's fixed ids, which every new map used to share.
    const fixed = syntheticDocument({ topics: 1 });
    expect(first.id).not.toBe(fixed.id);
    expect(first.root).not.toBe(fixed.root);
  });

  it('is one valid topic called "New map", authored by the actor', () => {
    const map = blankMap(ACTOR, AT);
    expect(isDocumentId(map.id)).toBe(true);
    expect(findViolations(map)).toEqual([]);
    expect(map.topics).toHaveLength(1);
    const root = map.topics[0]!;
    expect(root.id).toBe(map.root);
    expect(root.text).toEqual([{ t: 'New map' }]);
    expect(root.provenance).toEqual({
      createdBy: ACTOR,
      createdAt: AT,
      changedBy: ACTOR,
      changedAt: AT,
    });
  });
});
