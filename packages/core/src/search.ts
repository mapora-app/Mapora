/**
 * Search, as the app and an agent both compare text - and the agent's own
 * search, which ranks: an agent takes the first few answers, where a person
 * steps through every match in the order the map reads (`find.ts` in `ui`).
 *
 * Pure.
 */
import type { MaporaDocument, Topic, TopicId, TopicType } from '@mapora/schema';

/**
 * Text as a search compares it: lowercase, accents off, runs of whitespace
 * as one space. "cekanje" finds "čekanje" and "resume" finds "Résumé" - the
 * way people type a search, not the way they type a name.
 */
export function foldForSearch(text: string): string {
  return (
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      // These carry their mark in the letter itself, so NFD leaves them be.
      .replace(/[đĐ]/g, 'd')
      .replace(/[łŁ]/g, 'l')
      .replace(/[øØ]/g, 'o')
      .toLowerCase()
      .replace(/\s+/g, ' ')
  );
}

export interface SearchHit {
  readonly topic: Topic;
  /** The way to it, from the topic under the central one down to its parent. */
  readonly path: readonly Topic[];
  /** The line of its note that matched, when the name alone did not. */
  readonly noteLine?: string;
  /** The sources whose paths matched. */
  readonly sources: readonly string[];
}

export interface SearchResult {
  /** Best first: in the name, then partly in it, then in the note, a tag or a source. */
  readonly hits: readonly SearchHit[];
  /** How many matched, shown or not. */
  readonly total: number;
}

const plain = (runs: readonly { readonly t: string }[] | undefined) =>
  (runs ?? []).map((run) => run.t).join('');

/**
 * Topics holding every word of `query`, in any order, anywhere in their name,
 * note, tags or sources' paths. Accents and case do not matter.
 */
export function searchTopics(
  doc: MaporaDocument,
  query: string,
  options: { readonly limit: number; readonly type?: TopicType },
): SearchResult {
  const phrase = foldForSearch(query).trim();
  if (phrase === '') return { hits: [], total: 0 };
  const words = [...new Set(phrase.split(' '))];
  const byId = new Map(doc.topics.map((t) => [t.id, t]));

  const found: { hit: SearchHit; rank: number }[] = [];
  for (const topic of doc.topics) {
    if (options.type !== undefined && topic.type !== options.type) continue;
    const name = foldForSearch(plain(topic.text));
    const note = plain(topic.note);
    const paths = (topic.sources ?? []).map((source) => source.path);
    const tags = (topic.tags ?? []).map((id) => doc.tags?.[id]?.label ?? id);
    const all = [
      name,
      foldForSearch(note),
      ...paths.map(foldForSearch),
      ...tags.map(foldForSearch),
    ].join('\n');
    if (!words.every((word) => all.includes(word))) continue;

    const inName = words.filter((word) => name.includes(word)).length;
    const rank =
      name === phrase
        ? 0
        : name.includes(phrase)
          ? 1
          : inName === words.length
            ? 2
            : inName > 0
              ? 3
              : 4;
    const has = (text: string) => {
      const folded = foldForSearch(text);
      return words.some((word) => folded.includes(word));
    };
    // The line with most of the words, not merely the first with one.
    let noteLine: string | undefined;
    if (inName < words.length) {
      let best = 0;
      for (const line of note.split(/\r\n|\r|\n/)) {
        const folded = foldForSearch(line);
        const count = words.filter((word) => folded.includes(word)).length;
        if (count > best) [best, noteLine] = [count, line.trim()];
      }
    }
    found.push({
      hit: {
        topic,
        path: ancestors(byId, topic),
        ...(noteLine !== undefined ? { noteLine } : {}),
        sources: paths.filter(has),
      },
      rank,
    });
  }
  // Shallower first within a rank, then by id: the same answer every time.
  found.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.hit.path.length - b.hit.path.length ||
      (a.hit.topic.id < b.hit.topic.id ? -1 : 1),
  );
  return { hits: found.slice(0, options.limit).map((f) => f.hit), total: found.length };
}

function ancestors(byId: ReadonlyMap<TopicId, Topic>, topic: Topic): Topic[] {
  const path: Topic[] = [];
  const seen = new Set<TopicId>([topic.id]);
  let at = topic.parent === null ? undefined : byId.get(topic.parent);
  while (at !== undefined && at.parent !== null && !seen.has(at.id)) {
    seen.add(at.id);
    path.unshift(at);
    at = byId.get(at.parent);
  }
  return path;
}
