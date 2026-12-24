/**
 * fast-check arbitraries for property tests.
 *
 * Kept in `src` so the property tests and (later) the convergence fuzzer share
 * one generator. Rule 5 of the constitution: one implementation per concept.
 */
import fc from 'fast-check';
import type {
  MaporaDocument,
  Ext,
  FractionalIndex,
  RichText,
  Topic,
  TopicId,
  TopicType,
} from '@mapora/schema';
import { documentIdFromBytes, topicIdFromBytes } from './identity.ts';

export const idBytesArb = fc.uint8Array({ minLength: 16, maxLength: 16 });

export const topicIdArb: fc.Arbitrary<TopicId> = idBytesArb.map(topicIdFromBytes);

const TOPIC_TYPES: readonly TopicType[] = [
  'topic',
  'task',
  'decision',
  'question',
  'risk',
  'idea',
  'reference',
];

/** Text that has actually broken editors: Serbian, RTL, CJK, ZWJ, combining. */
export const NASTY_STRINGS: readonly string[] = [
  '',
  'plain',
  'Ćirilica i latinica: ćčšđž ĆČŠĐŽ',
  'Ћирилица: чшђжљњ ЧШЂЖЉЊ',
  'العربية نص من اليمين إلى اليسار',
  '日本語のテキスト',
  '👨‍👩‍👧‍👦 family zwj',
  'é combining acute',
  'é precomposed acute',
  'bidi ‮override‬ end',
  'quote " backslash \\ newline \n tab \t',
  '{#t3q type=task}',
  '</mapora:content>',
  '\u0000 null escape',
];

export const textRunArb = fc
  .oneof(fc.constantFrom(...NASTY_STRINGS), fc.string())
  .map((t) => ({ t }));

export const richTextArb: fc.Arbitrary<RichText> = fc.array(textRunArb, {
  minLength: 1,
  maxLength: 3,
});

export const extArb: fc.Arbitrary<Ext> = fc.dictionary(
  fc.string({ minLength: 1, maxLength: 12 }),
  fc.oneof(fc.string(), fc.integer({ min: -1000, max: 1000 }), fc.boolean()),
  { maxKeys: 4 },
);

interface DocumentSeed {
  readonly docBytes: Uint8Array;
  readonly topicBytes: readonly Uint8Array[];
  readonly parentPicks: readonly number[];
  readonly texts: readonly RichText[];
  readonly types: readonly TopicType[];
  readonly exts: readonly (Ext | undefined)[];
}

function buildDocument(seed: DocumentSeed): MaporaDocument {
  // Unique ids only: a repeated id is not a representable document.
  const ids: TopicId[] = [];
  for (const bytes of seed.topicBytes) {
    const id = topicIdFromBytes(bytes);
    if (!ids.includes(id)) ids.push(id);
  }

  const topics: Topic[] = ids.map((id, i) => {
    // Parent is always an EARLIER topic, so the result is acyclic by construction.
    const parent = i === 0 ? null : ids[seed.parentPicks[i - 1]! % i]!;
    const text = seed.texts[i % seed.texts.length] ?? [{ t: '' }];
    const type = seed.types[i % seed.types.length] ?? 'topic';
    const ext = seed.exts[i % seed.exts.length];
    const topic: Topic = {
      id,
      parent,
      order: `a${i.toString(36)}` as FractionalIndex,
      text,
      type,
      ...(ext !== undefined && Object.keys(ext).length > 0 ? { ext } : {}),
    };
    return topic;
  });

  return {
    formatVersion: '0.1.0',
    id: documentIdFromBytes(seed.docBytes),
    root: ids[0]!,
    topics,
  };
}

export const documentArb: fc.Arbitrary<MaporaDocument> = fc
  .record({
    docBytes: idBytesArb,
    topicBytes: fc.array(idBytesArb, { minLength: 1, maxLength: 8 }),
    parentPicks: fc.array(fc.nat(50), { minLength: 8, maxLength: 8 }),
    texts: fc.array(richTextArb, { minLength: 1, maxLength: 4 }),
    types: fc.array(fc.constantFrom(...TOPIC_TYPES), { minLength: 1, maxLength: 4 }),
    exts: fc.array(fc.option(extArb, { nil: undefined }), { minLength: 1, maxLength: 4 }),
  })
  .map(buildDocument);
