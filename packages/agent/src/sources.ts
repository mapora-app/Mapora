/**
 * Is what a topic says still so? A topic names the project's files it was
 * written from, each with a hash of what it held when the topic was last
 * checked (ADR-0035); this reads them again and says which have changed.
 *
 * A changed file does not make a topic wrong, and an unchanged one does not
 * make it right. It says where to look.
 */
import type { MaporaDocument, Topic, TopicId, TopicSource } from '@mapora/core';

/** What there is of a file now. */
export type FileState =
  | { readonly kind: 'file'; readonly sha256: string }
  | { readonly kind: 'missing' }
  /** There, and not one a topic may be checked against. `why` is ours, never the file's. */
  | { readonly kind: 'unreadable'; readonly why: string };

/** The files of the project a map is about. Only ever asked whether one changed: never for what is in it. */
export interface ProjectFiles {
  state(path: string): Promise<FileState>;
}

export interface OutdatedSource {
  readonly source: TopicSource;
  readonly now: 'changed' | 'missing' | 'unreadable';
  readonly why?: string;
}

export interface SourceCheck {
  /** In the map's own order, each with the sources that are not as they were. */
  readonly outdated: readonly {
    readonly topic: Topic;
    readonly sources: readonly OutdatedSource[];
  }[];
  /** How many topics have every source as it was. */
  readonly current: number;
  /** How many name no source. */
  readonly without: number;
}

/** The files read at once: enough to be quick, not to crowd out whatever else is running. */
const AT_ONCE = 16;

/** The state of each of `paths`, every file read once however many topics name it. */
export async function statesOf(
  files: ProjectFiles,
  paths: Iterable<string>,
): Promise<Map<string, FileState>> {
  const states = new Map<string, FileState>();
  const waiting = [...new Set(paths)];
  const worker = async () => {
    for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
      states.set(path, await files.state(path));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return states;
}

/** Check `doc` - the whole map, or the branch at `under` - against the project's files. */
export async function checkSources(
  doc: MaporaDocument,
  files: ProjectFiles,
  under: TopicId = doc.root,
): Promise<SourceCheck> {
  const topics = branch(doc, under);
  const states = await statesOf(
    files,
    topics.flatMap((t) => (t.sources ?? []).map((s) => s.path)),
  );
  const outdated: { topic: Topic; sources: OutdatedSource[] }[] = [];
  let current = 0;
  let without = 0;
  for (const topic of topics) {
    if (topic.sources === undefined || topic.sources.length === 0) {
      without++;
      continue;
    }
    const off: OutdatedSource[] = [];
    for (const source of topic.sources) {
      const state = states.get(source.path)!;
      if (state.kind === 'missing') off.push({ source, now: 'missing' });
      else if (state.kind === 'unreadable')
        off.push({ source, now: 'unreadable', why: state.why });
      else if (state.sha256 !== source.sha256) off.push({ source, now: 'changed' });
    }
    if (off.length > 0) outdated.push({ topic, sources: off });
    else current++;
  }
  return { outdated, current, without };
}

/** The topics at and under `under`, in the order the map reads. */
function branch(doc: MaporaDocument, under: TopicId): Topic[] {
  const children = new Map<TopicId, Topic[]>();
  for (const topic of doc.topics) {
    if (topic.parent === null) continue;
    const list = children.get(topic.parent);
    if (list === undefined) children.set(topic.parent, [topic]);
    else list.push(topic);
  }
  for (const list of children.values())
    list.sort((a, b) => (a.order < b.order ? 1 : a.order > b.order ? -1 : 0));
  const out: Topic[] = [];
  const stack = doc.topics.filter((t) => t.id === under);
  while (stack.length > 0) {
    const topic = stack.pop()!;
    out.push(topic);
    stack.push(...(children.get(topic.id) ?? []));
  }
  return out;
}
