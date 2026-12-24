/**
 * Find: which topics a search matches, in the order a reader meets them.
 *
 * Pure, so it is tested without a DOM; the find bar is a thin layer over it.
 */
import {
  foldForSearch,
  type MaporaDocument,
  type Topic,
  type TopicId,
} from '@mapora/core';

export { foldForSearch };

export interface FindMatch {
  readonly id: TopicId;
  readonly inName: boolean;
  readonly inNote: boolean;
}

interface Searchable {
  /** Every topic, root first, each before its children, siblings in order. */
  readonly order: readonly TopicId[];
  readonly position: ReadonlyMap<TopicId, number>;
  readonly names: ReadonlyMap<TopicId, string>;
  readonly notes: ReadonlyMap<TopicId, string>;
}

/**
 * Per document version: a search runs on every keystroke, and folding ten
 * thousand names each time would be most of its cost. Documents are
 * immutable, so the fold is computed once per edit and dropped with it.
 */
const SEARCHABLE = new WeakMap<MaporaDocument, Searchable>();

function searchableOf(doc: MaporaDocument): Searchable {
  const cached = SEARCHABLE.get(doc);
  if (cached !== undefined) return cached;

  const children = new Map<TopicId, Topic[]>();
  for (const topic of doc.topics) {
    if (topic.parent === null) continue;
    const list = children.get(topic.parent) ?? [];
    list.push(topic);
    children.set(topic.parent, list);
  }
  for (const list of children.values()) {
    list.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  }

  // Depth-first, iteratively: a deep map must not run out of stack.
  const order: TopicId[] = [];
  const stack: TopicId[] = [doc.root];
  while (stack.length > 0) {
    const id = stack.pop()!;
    order.push(id);
    const kids = children.get(id) ?? [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!.id);
  }

  const names = new Map<TopicId, string>();
  const notes = new Map<TopicId, string>();
  for (const topic of doc.topics) {
    names.set(topic.id, foldForSearch(topic.text.map((run) => run.t).join('')));
    if (topic.note !== undefined) {
      notes.set(topic.id, foldForSearch(topic.note.map((run) => run.t).join('')));
    }
  }
  const searchable: Searchable = {
    order,
    position: new Map(order.map((id, index) => [id, index])),
    names,
    notes,
  };
  SEARCHABLE.set(doc, searchable);
  return searchable;
}

/** The topics whose name - or note, unless `notes` is false - contains `query`. */
export function findTopics(
  doc: MaporaDocument,
  query: string,
  options: { readonly notes?: boolean } = {},
): FindMatch[] {
  const wanted = foldForSearch(query).trim();
  if (wanted === '') return [];
  const searchable = searchableOf(doc);
  const matches: FindMatch[] = [];
  for (const id of searchable.order) {
    const inName = searchable.names.get(id)?.includes(wanted) === true;
    const inNote =
      options.notes !== false && searchable.notes.get(id)?.includes(wanted) === true;
    if (inName || inNote) matches.push({ id, inName, inNote });
  }
  return matches;
}

/**
 * Which match to go to from `from`: the next one after it in reading order
 * (`step` 1) or the one before it (-1), going round at the ends. `inclusive`
 * lets `from` itself count, so typing another letter stays on a topic that
 * still matches rather than jumping past it.
 */
export function stepMatch(
  doc: MaporaDocument,
  matches: readonly FindMatch[],
  from: TopicId | undefined,
  step: 1 | -1,
  inclusive: boolean,
): number {
  if (matches.length === 0) return -1;
  const position = searchableOf(doc).position;
  const at = from === undefined ? undefined : position.get(from);
  if (at === undefined) return step === 1 ? 0 : matches.length - 1;
  const positions = matches.map((m) => position.get(m.id) ?? 0);
  if (step === 1) {
    const index = positions.findIndex((p) => (inclusive ? p >= at : p > at));
    return index === -1 ? 0 : index;
  }
  for (let i = positions.length - 1; i >= 0; i--) {
    if (inclusive ? positions[i]! <= at : positions[i]! < at) return i;
  }
  return matches.length - 1;
}
