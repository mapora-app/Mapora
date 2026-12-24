import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { MaporaDocument, FractionalIndex } from '@mapora/schema';
import { parseDocument, serialiseDocument } from './serialise.ts';
import { documentArb, NASTY_STRINGS } from './arbitraries.ts';
import { documentIdFromBytes, topicIdFromBytes } from './identity.ts';

function tinyDocument(overrides: Partial<MaporaDocument> = {}): MaporaDocument {
  const root = topicIdFromBytes(new Uint8Array(16));
  return {
    formatVersion: '0.1.0',
    id: documentIdFromBytes(new Uint8Array(16)),
    root,
    topics: [
      {
        id: root,
        parent: null,
        order: 'a0' as FractionalIndex,
        text: [{ t: 'Root' }],
        type: 'topic',
      },
    ],
    ...overrides,
  };
}

describe('determinism (gate 3)', () => {
  it('serialising is idempotent through a parse', () => {
    fc.assert(
      fc.property(documentArb, (doc) => {
        const once = serialiseDocument(doc);
        const twice = serialiseDocument(parseDocument(once));
        expect(twice).toBe(once);
      }),
      { numRuns: 1000 },
    );
  });

  it('produces identical bytes on repeated runs', () => {
    fc.assert(
      fc.property(documentArb, (doc) => {
        expect(serialiseDocument(doc)).toBe(serialiseDocument(doc));
      }),
      { numRuns: 1000 },
    );
  });

  it('does not depend on the order topics arrive in', () => {
    fc.assert(
      fc.property(documentArb, (doc) => {
        const reversed: MaporaDocument = { ...doc, topics: [...doc.topics].reverse() };
        expect(serialiseDocument(reversed)).toBe(serialiseDocument(doc));
      }),
      { numRuns: 500 },
    );
  });

  it('emits one topic per line, so a changed topic is a changed line', () => {
    fc.assert(
      fc.property(documentArb, (doc) => {
        const lines = serialiseDocument(doc).split('\n');
        const opening = lines.findIndex((l) => l.trim() === '"topics": [');
        expect(opening).toBeGreaterThan(-1);
        const topicLines = lines
          .slice(opening + 1)
          .filter((l) => l.startsWith('    {')).length;
        expect(topicLines).toBe(doc.topics.length);
      }),
      { numRuns: 300 },
    );
  });

  it('ends with exactly one trailing newline and uses no CR', () => {
    fc.assert(
      fc.property(documentArb, (doc) => {
        const text = serialiseDocument(doc);
        expect(text.endsWith('\n')).toBe(true);
        expect(text.endsWith('\n\n')).toBe(false);
        expect(text.includes('\r')).toBe(false);
      }),
      { numRuns: 300 },
    );
  });
});

describe('round trip (gate 3)', () => {
  it('preserves the topic set', () => {
    fc.assert(
      fc.property(documentArb, (doc) => {
        const back = parseDocument(serialiseDocument(doc));
        expect(back.topics.map((t) => t.id).sort()).toEqual(
          doc.topics.map((t) => t.id).sort(),
        );
        expect(back.root).toBe(doc.root);
        expect(back.id).toBe(doc.id);
      }),
      { numRuns: 1000 },
    );
  });

  it('emits valid JSON', () => {
    fc.assert(
      fc.property(documentArb, (doc) => {
        expect(() => JSON.parse(serialiseDocument(doc))).not.toThrow();
      }),
      { numRuns: 1000 },
    );
  });
});

describe('unknown field preservation (gate 3)', () => {
  it('keeps ext keys written by a newer version', () => {
    const doc = tinyDocument({
      ext: { somethingNewer: { nested: [1, 2, 3] }, flag: true },
    });
    const back = parseDocument(serialiseDocument(doc));
    expect(back.ext).toEqual({ somethingNewer: { nested: [1, 2, 3] }, flag: true });
  });

  it('keeps ext keys on a topic', () => {
    const root = topicIdFromBytes(new Uint8Array(16));
    const doc = tinyDocument({
      topics: [
        {
          id: root,
          parent: null,
          order: 'a0' as FractionalIndex,
          text: [{ t: 'Root' }],
          type: 'topic',
          ext: { fromTheFuture: 'keep me' },
        },
      ],
    });
    const back = parseDocument(serialiseDocument(doc));
    expect(back.topics[0]?.ext).toEqual({ fromTheFuture: 'keep me' });
  });

  it('sorts ext keys so their order cannot change the bytes', () => {
    const a = serialiseDocument(tinyDocument({ ext: { b: 1, a: 2 } }));
    const b = serialiseDocument(tinyDocument({ ext: { a: 2, b: 1 } }));
    expect(a).toBe(b);
  });
});

describe('unicode (gate 7)', () => {
  it('round-trips Serbian, RTL, CJK, emoji and combining marks', () => {
    for (const text of NASTY_STRINGS) {
      const doc = tinyDocument({
        topics: [
          {
            id: topicIdFromBytes(new Uint8Array(16)),
            parent: null,
            order: 'a0' as FractionalIndex,
            text: [{ t: text }],
            type: 'topic',
          },
        ],
        root: topicIdFromBytes(new Uint8Array(16)),
      });
      const back = parseDocument(serialiseDocument(doc));
      expect(back.topics[0]?.text[0]?.t).toBe(text.normalize('NFC'));
    }
  });

  it('normalises to NFC, so the same text is always the same bytes', () => {
    const combining = tinyDocument({
      topics: [
        {
          id: topicIdFromBytes(new Uint8Array(16)),
          parent: null,
          order: 'a0' as FractionalIndex,
          text: [{ t: 'é' }],
          type: 'topic',
        },
      ],
    });
    const precomposed = tinyDocument({
      topics: [
        {
          id: topicIdFromBytes(new Uint8Array(16)),
          parent: null,
          order: 'a0' as FractionalIndex,
          text: [{ t: 'é' }],
          type: 'topic',
        },
      ],
    });
    expect(serialiseDocument(combining)).toBe(serialiseDocument(precomposed));
  });
});

describe('canonical key order is enforced, not assumed', () => {
  it('throws on a topic field with no declared position', () => {
    const root = topicIdFromBytes(new Uint8Array(16));
    const doc = tinyDocument({
      topics: [
        {
          id: root,
          parent: null,
          order: 'a0' as FractionalIndex,
          text: [{ t: 'Root' }],
          type: 'topic',
          // A field someone added to the type without adding it to the key
          // order. Silently placing it would end the determinism guarantee.
          surprise: 'where do I go?',
        } as never,
      ],
    });
    expect(() => serialiseDocument(doc)).toThrow(/no position in the canonical order/);
  });

  it('refuses non-finite and oversized numbers', () => {
    expect(() => serialiseDocument(tinyDocument({ ext: { n: Number.NaN } }))).toThrow(
      TypeError,
    );
    expect(() => serialiseDocument(tinyDocument({ ext: { n: Infinity } }))).toThrow(
      TypeError,
    );
    expect(() => serialiseDocument(tinyDocument({ ext: { n: 1e21 } }))).toThrow(
      RangeError,
    );
  });

  it('normalises negative zero', () => {
    expect(serialiseDocument(tinyDocument({ ext: { n: -0 } }))).toContain('"n":0');
  });
});

describe('parse rejects malformed input', () => {
  it('rejects non-objects and missing required fields', () => {
    expect(() => parseDocument('[]')).toThrow(TypeError);
    expect(() => parseDocument('null')).toThrow(TypeError);
    expect(() => parseDocument('{"formatVersion":"0.1.0"}')).toThrow(TypeError);
    expect(() =>
      parseDocument('{"formatVersion":"0.1.0","id":"x","root":"y","topics":[]}'),
    ).toThrow(TypeError);
  });
});

describe('schema agreement', () => {
  it('every generated document validates against format v0', async () => {
    // Imported dynamically: core must not acquire a validator, so the check
    // lives at the test boundary rather than inside the engine.
    const { validateDocument } = await import('@mapora/schema/validate');
    const samples = fc.sample(documentArb, { numRuns: 200 });
    for (const doc of samples) {
      const result = validateDocument(JSON.parse(serialiseDocument(doc)));
      if (!result.ok) {
        throw new Error(
          `document failed schema validation: ${JSON.stringify(result.errors, null, 2)}`,
        );
      }
    }
  });
});
