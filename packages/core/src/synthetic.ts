/**
 * Synthetic documents, for benchmarks and the performance corpus.
 *
 * Pure and deterministic: the same arguments always produce the same document,
 * byte for byte. That is what makes a benchmark comparable between runs and
 * what lets docs/08's `corpus/synthetic/` be a committed script rather than
 * committed blobs.
 */
import type { MaporaDocument, Topic, TopicId } from '@mapora/schema';
import { documentIdFromBytes, topicIdFromBytes } from './identity.ts';
import { orderKeyAt } from './order.ts';

function idAt(index: number): TopicId {
  const bytes = new Uint8Array(16);
  bytes[12] = (index >>> 24) & 0xff;
  bytes[13] = (index >>> 16) & 0xff;
  bytes[14] = (index >>> 8) & 0xff;
  bytes[15] = index & 0xff;
  return topicIdFromBytes(bytes);
}

export interface SyntheticOptions {
  /** Total topics, root included. */
  readonly topics: number;
  /** Children per topic. */
  readonly branching?: number;
  /** Characters per topic label, which drives measured width. */
  readonly labelLength?: number;
}

/**
 * A balanced tree of `topics` nodes with the given branching factor.
 *
 * Balanced rather than random on purpose: a benchmark should measure the code,
 * not the shape of someone's PRNG, and a regression is only legible against a
 * fixed shape.
 */
export function syntheticDocument(options: SyntheticOptions): MaporaDocument {
  const total = Math.max(1, Math.trunc(options.topics));
  const branching = Math.max(1, Math.trunc(options.branching ?? 6));
  const labelLength = Math.max(1, Math.trunc(options.labelLength ?? 18));

  const topics: Topic[] = [];
  for (let i = 0; i < total; i++) {
    const parentIndex = i === 0 ? -1 : Math.floor((i - 1) / branching);
    const position = i === 0 ? 0 : (i - 1) % branching;
    const label = `Topic ${i}`.padEnd(labelLength, '.').slice(0, labelLength);
    topics.push({
      id: idAt(i),
      parent: parentIndex < 0 ? null : idAt(parentIndex),
      order: orderKeyAt(position),
      text: [{ t: label }],
      type: 'topic',
    });
  }

  return {
    formatVersion: '0.1.0',
    id: documentIdFromBytes(new Uint8Array(16)),
    root: idAt(0),
    topics,
    relations: [],
  };
}
