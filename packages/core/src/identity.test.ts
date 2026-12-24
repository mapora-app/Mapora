import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { BASE32_ALPHABET, ID_BODY_LENGTH, ALIAS_MIN_LENGTH } from '@mapora/schema';
import {
  deriveAliases,
  encodeIdBody,
  idBody,
  isTopicId,
  resolveAlias,
  topicIdFromBytes,
} from './identity.ts';
import { idBytesArb, topicIdArb } from './arbitraries.ts';

const ALPHABET = new Set(BASE32_ALPHABET);

describe('canonical ids', () => {
  it('encodes 16 bytes to a fixed-length body in the declared alphabet', () => {
    fc.assert(
      fc.property(idBytesArb, (bytes) => {
        const body = encodeIdBody(bytes);
        expect(body).toHaveLength(ID_BODY_LENGTH);
        for (const ch of body) expect(ALPHABET.has(ch)).toBe(true);
      }),
      { numRuns: 1000 },
    );
  });

  it('is deterministic: same bytes, same id, always', () => {
    fc.assert(
      fc.property(idBytesArb, (bytes) => {
        expect(encodeIdBody(bytes)).toBe(encodeIdBody(Uint8Array.from(bytes)));
      }),
      { numRuns: 1000 },
    );
  });

  it('is injective: different bytes give different ids', () => {
    fc.assert(
      fc.property(idBytesArb, idBytesArb, (a, b) => {
        const same = a.every((v, i) => v === b[i]);
        if (same) return;
        expect(encodeIdBody(a)).not.toBe(encodeIdBody(b));
      }),
      { numRuns: 1000 },
    );
  });

  it('rejects the wrong number of bytes', () => {
    expect(() => encodeIdBody(new Uint8Array(15))).toThrow(RangeError);
    expect(() => encodeIdBody(new Uint8Array(17))).toThrow(RangeError);
  });

  it('round-trips through the type guard', () => {
    fc.assert(
      fc.property(topicIdArb, (id) => {
        expect(isTopicId(id)).toBe(true);
        expect(idBody(id)).toHaveLength(ID_BODY_LENGTH);
      }),
      { numRuns: 500 },
    );
  });

  it('rejects ids that are not ours', () => {
    for (const bad of [
      '',
      't_',
      't_short',
      'x_' + 'a'.repeat(26),
      't_' + 'i'.repeat(26),
    ]) {
      expect(isTopicId(bad)).toBe(false);
    }
  });
});

describe('derived aliases (ADR-0008)', () => {
  const idSetArb = fc
    .array(idBytesArb, { minLength: 1, maxLength: 40 })
    .map((all) => [...new Set(all.map(topicIdFromBytes))]);

  it('gives every topic a unique alias', () => {
    fc.assert(
      fc.property(idSetArb, (ids) => {
        const aliases = deriveAliases(ids);
        expect(aliases.size).toBe(ids.length);
        expect(new Set(aliases.values()).size).toBe(ids.length);
      }),
      { numRuns: 1000 },
    );
  });

  it('makes each alias a prefix of its own id, at least the minimum length', () => {
    fc.assert(
      fc.property(idSetArb, (ids) => {
        for (const [id, alias] of deriveAliases(ids)) {
          expect(alias.startsWith('t')).toBe(true);
          const body = alias.slice(1);
          expect(body.length).toBeGreaterThanOrEqual(
            Math.min(ALIAS_MIN_LENGTH, idBody(id).length),
          );
          expect(idBody(id).startsWith(body)).toBe(true);
        }
      }),
      { numRuns: 1000 },
    );
  });

  /**
   * The property the whole scheme rests on: two replicas holding converged
   * state must compute identical aliases, and they see that state in whatever
   * order their own history produced.
   */
  it('depends only on the set of ids, not their order', () => {
    fc.assert(
      fc.property(
        idSetArb,
        fc.array(fc.nat(), { minLength: 0, maxLength: 40 }),
        (ids, noise) => {
          const shuffled = [...ids];
          // A deterministic permutation driven by generated data, not by an RNG.
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = (noise[i % Math.max(noise.length, 1)] ?? i) % (i + 1);
            const a = shuffled[i]!;
            const b = shuffled[j]!;
            shuffled[i] = b;
            shuffled[j] = a;
          }
          const first = deriveAliases(ids);
          const second = deriveAliases(shuffled);
          expect(second.size).toBe(first.size);
          for (const [id, alias] of first) expect(second.get(id)).toBe(alias);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('resolves every alias back to its own id', () => {
    fc.assert(
      fc.property(idSetArb, (ids) => {
        for (const [id, alias] of deriveAliases(ids)) {
          expect(resolveAlias(alias, ids)).toBe(id);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('refuses to guess when an alias is ambiguous', () => {
    // Two ids sharing a long prefix: a 3-char alias cannot distinguish them.
    const a = topicIdFromBytes(new Uint8Array(16));
    const bytes = new Uint8Array(16);
    bytes[15] = 1;
    const b = topicIdFromBytes(bytes);
    expect(a).not.toBe(b);

    const ids = [a, b];
    expect(resolveAlias('t000', ids)).toBeUndefined();

    // ...and the derived aliases are long enough to be unambiguous anyway.
    for (const [id, alias] of deriveAliases(ids)) {
      expect(resolveAlias(alias, ids)).toBe(id);
    }
  });

  it('lengthens an alias when a colliding topic appears', () => {
    const a = topicIdFromBytes(new Uint8Array(16));
    const bytes = new Uint8Array(16);
    bytes[15] = 1;
    const b = topicIdFromBytes(bytes);

    const alone = deriveAliases([a]).get(a)!;
    const together = deriveAliases([a, b]).get(a)!;

    expect(alone).toHaveLength(1 + ALIAS_MIN_LENGTH);
    expect(together.length).toBeGreaterThan(alone.length);
    expect(together.startsWith(alone)).toBe(true);
  });

  it('handles the single-topic and empty cases', () => {
    expect(deriveAliases([]).size).toBe(0);
    const only = topicIdFromBytes(new Uint8Array(16));
    expect(deriveAliases([only]).get(only)).toBe(`t${idBody(only).slice(0, 3)}`);
  });

  it('ignores duplicates in its input', () => {
    const id = topicIdFromBytes(new Uint8Array(16));
    expect(deriveAliases([id, id, id]).size).toBe(1);
  });
});
