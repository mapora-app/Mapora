/**
 * Copy and paste of branches. Pure: no clipboard, no DOM - MapView supplies
 * those - so it is tested in Node.
 *
 * What goes on the system clipboard is PLAIN TEXT, one topic per line,
 * indented two spaces a level. Pasted into a mail or a document it reads as
 * an outline, and pasted back here it rebuilds the same tree. The view keeps
 * the full branch beside it - notes, tasks, tags - and uses that when the
 * clipboard still holds exactly the text it wrote; text from anywhere else is
 * read as an outline, bullets and numbering and all.
 *
 * Pasted topics get NEW ids, always: a paste is new work, and the same id
 * twice in a document is an invariant violation.
 */
import type { MaporaDocument, Operation, Topic, TopicId, TopicPatch } from '@mapora/core';

/** A copied topic and everything under it: parents before children, siblings in order. */
export interface Branch {
  readonly root: TopicId;
  readonly topics: readonly Topic[];
}

/** One line of a pasted outline. */
export interface OutlineItem {
  readonly text: string;
  readonly children: readonly OutlineItem[];
}

function byOrder(a: Topic, b: Topic): number {
  return a.order < b.order ? -1 : a.order > b.order ? 1 : 0;
}

function childrenIndex(document: MaporaDocument): Map<TopicId, Topic[]> {
  const children = new Map<TopicId, Topic[]>();
  for (const topic of document.topics) {
    if (topic.parent === null) continue;
    const list = children.get(topic.parent);
    if (list === undefined) children.set(topic.parent, [topic]);
    else list.push(topic);
  }
  for (const list of children.values()) list.sort(byOrder);
  return children;
}

export function branchOf(document: MaporaDocument, id: TopicId): Branch | undefined {
  const top = document.topics.find((t) => t.id === id);
  if (top === undefined) return undefined;
  const children = childrenIndex(document);
  const topics: Topic[] = [top];
  for (let i = 0; i < topics.length; i++)
    topics.push(...(children.get(topics[i]!.id) ?? []));
  return { root: id, topics };
}

const label = (topic: Topic): string => topic.text.map((run) => run.t).join('');

/** One topic per line, two spaces a level; line breaks inside a name become spaces. */
export function branchToText(branch: Branch): string {
  const byParent = new Map<TopicId, Topic[]>();
  for (const topic of branch.topics) {
    if (topic.parent === null || topic.id === branch.root) continue;
    const list = byParent.get(topic.parent);
    if (list === undefined) byParent.set(topic.parent, [topic]);
    else list.push(topic);
  }
  const lines: string[] = [];
  const walk = (topic: Topic, depth: number): void => {
    lines.push(`${'  '.repeat(depth)}${label(topic).replace(/\s*[\r\n]+\s*/g, ' ')}`);
    for (const child of byParent.get(topic.id) ?? []) walk(child, depth + 1);
  };
  const root = branch.topics.find((t) => t.id === branch.root);
  if (root !== undefined) walk(root, 0);
  return lines.join('\n');
}

/** Bullets and numbering a list copied from elsewhere may carry. */
const MARKER = /^(?:[-*+•▪◦‣–]|\d+[.)]|[a-z][.)])\s+/iu;

/** Leading whitespace as a width: a tab counts as four spaces. */
function indentOf(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 4;
    else break;
  }
  return width;
}

/**
 * Indented lines as a tree. A line nests under the nearest line above it
 * that is indented less; blank lines are skipped; bullets and numbers go.
 */
export function textToOutline(text: string): OutlineItem[] {
  interface Building {
    text: string;
    children: Building[];
  }
  const roots: Building[] = [];
  const stack: { indent: number; item: Building }[] = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const name = raw.trim().replace(MARKER, '').trim();
    if (name === '') continue;
    const indent = indentOf(raw);
    const item: Building = { text: name, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) stack.pop();
    if (stack.length === 0) roots.push(item);
    else stack[stack.length - 1]!.item.children.push(item);
    stack.push({ indent, item });
  }
  return roots;
}

/**
 * The fields a pasted topic keeps, made safe for `target`: a "blocked by"
 * pointing inside the copied branch is re-pointed at the new copy, one
 * pointing at a topic `target` does not have is dropped, and so are tags and
 * markers `target` does not define. Without that, pasting into another map
 * would be refused by the reference invariant - or worse, show raw tag ids.
 */
function patchFor(
  topic: Topic,
  target: MaporaDocument,
  newId: ReadonlyMap<TopicId, TopicId>,
  exists: ReadonlySet<TopicId>,
): TopicPatch {
  const patch: Record<string, unknown> = { text: topic.text };
  if (topic.type !== undefined) patch['type'] = topic.type;
  if (topic.note !== undefined) patch['note'] = topic.note;
  if (topic.collapsed === true) patch['collapsed'] = true;
  if (topic.rollup !== undefined) patch['rollup'] = topic.rollup;
  if (topic.style !== undefined) patch['style'] = topic.style;
  if (topic.ext !== undefined) patch['ext'] = topic.ext;
  if (topic.task !== undefined) {
    const { blockedBy, ...rest } = topic.task;
    const kept = (blockedBy ?? [])
      .map((id) => newId.get(id) ?? (exists.has(id) ? id : undefined))
      .filter((id): id is TopicId => id !== undefined);
    patch['task'] = kept.length > 0 ? { ...rest, blockedBy: kept } : rest;
  }
  const tags = (topic.tags ?? []).filter((tag) => target.tags?.[tag] !== undefined);
  if (tags.length > 0) patch['tags'] = tags;
  const legend = target.legend?.markers;
  const markers = (topic.markers ?? []).filter(
    (m) => legend !== undefined && m in legend,
  );
  if (markers.length > 0) patch['markers'] = markers;
  return patch as TopicPatch;
}

export interface Paste {
  readonly operations: readonly Operation[];
  /** The ids of the pasted top-level topics, in order. */
  readonly roots: readonly TopicId[];
}

/**
 * The operations that recreate `source` under `parent`, starting at `index`,
 * with fresh ids from `mintId`. Parents are created before their children, so
 * the batch applies in order as one undo step.
 */
export function pasteOperations(
  source: Branch | readonly OutlineItem[],
  target: MaporaDocument,
  parent: TopicId,
  index: number,
  mintId: () => TopicId,
): Paste {
  const operations: Operation[] = [];
  const roots: TopicId[] = [];

  if ('root' in source) {
    const newId = new Map<TopicId, TopicId>();
    for (const topic of source.topics) newId.set(topic.id, mintId());
    const exists = new Set(target.topics.map((t) => t.id));
    const position = new Map<TopicId, number>();
    for (const topic of source.topics) {
      const id = newId.get(topic.id)!;
      const isTop = topic.id === source.root;
      const under = isTop ? parent : newId.get(topic.parent!)!;
      const slot = isTop ? index : (position.get(under) ?? 0);
      position.set(under, slot + 1);
      operations.push({
        op: 'createTopic',
        id,
        parent: under,
        index: slot,
        patch: patchFor(topic, target, newId, exists),
      });
      if (isTop) roots.push(id);
    }
    return { operations, roots };
  }

  const place = (
    items: readonly OutlineItem[],
    under: TopicId,
    start: number,
    top: boolean,
  ): void => {
    items.forEach((item, i) => {
      const id = mintId();
      operations.push({
        op: 'createTopic',
        id,
        parent: under,
        index: start + i,
        patch: { text: [{ t: item.text }] },
      });
      if (top) roots.push(id);
      place(item.children, id, 0, false);
    });
  };
  place(source, parent, index, true);
  return { operations, roots };
}
