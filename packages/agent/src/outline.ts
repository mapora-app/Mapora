/**
 * The map as an outline an agent reads in a few hundred tokens: the Markdown
 * projection of docs/03, read-only. Agents write through the tools, by id -
 * never by handing a file back.
 *
 *     # Kuća {#t_…}
 *     - Plan {#t_… more=2}
 *     - Design {#t_… type=task start=2026-11-03 due=2026-11-06 progress=60}
 *       > the note, a line at a time
 *
 * Text cannot forge structure: in a name or a note, `\`, `{` and `}` are
 * escaped with a backslash and a line break is written `\n`, so a name cannot
 * end its own line, start another topic, or add attributes to itself or
 * anything else. (The envelope then makes `<`, `>` and `&` inert.)
 *
 * Reads are budgeted, and say so when cut short - contract rule 6: an
 * outline silently missing its last third makes an agent confidently wrong.
 * `more=N` says how many topics a depth limit left out under a topic.
 */
import type { MaporaDocument, Topic, TopicId } from '@mapora/core';

/** Escaped so that text is only ever text. */
export function escapeText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(LINE_BREAK, '\\n');
}

/**
 * Every character that ends a line somewhere: a model may read any of them as
 * one, so in a name each is written `\n` - not only the ones a parser counts.
 */
const LINE_BREAK = /\r\n|[\r\n\u000B\u000C\u0085\u2028\u2029]/g;

/**
 * An attribute value: bare when it is a plain word, quoted otherwise - and
 * escaped like a name inside the quotes, braces too: a tag called
 * `x {#t_fake type=task}` must not put a second attribute group inside the
 * first. (The red-team corpus found it.)
 */
function value(text: string): string {
  return /^[\p{L}\p{N}_.:/@-]+$/u.test(text)
    ? text
    : `"${escapeText(text).replace(/"/g, '\\"')}"`;
}

const list = (values: readonly string[]) => `[${values.map(value).join(',')}]`;

const plain = (topic: Topic) => topic.text.map((run) => run.t).join('');

/** Rough tokens in `text`: about four characters each. Generous, never exact. */
export function tokensIn(text: string): number {
  return Math.ceil(text.length / 4);
}

export interface OutlineOptions {
  /** How deep to go below the root, which is 0. Unlimited when absent. */
  readonly depth?: number;
  /** Most tokens to return. Default 4000. */
  readonly budget?: number;
  /** Carry on from this topic: the `continueFrom` of an outline cut short. */
  readonly from?: TopicId;
}

export interface Outline {
  readonly text: string;
  readonly topics: number;
  /** True when the budget ran out before the map did. */
  readonly truncated: boolean;
  /** Where to carry on from, when truncated. */
  readonly continueFrom?: TopicId;
}

function childrenOf(doc: MaporaDocument): Map<TopicId, Topic[]> {
  const children = new Map<TopicId, Topic[]>();
  for (const topic of doc.topics) {
    if (topic.parent === null) continue;
    const list = children.get(topic.parent);
    if (list === undefined) children.set(topic.parent, [topic]);
    else list.push(topic);
  }
  for (const list of children.values()) {
    list.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  }
  return children;
}

/** One topic's attributes, after its id. */
function attributes(doc: MaporaDocument, topic: Topic, hidden: number): string {
  const parts: string[] = [`#${topic.id}`];
  if (topic.type !== 'topic') parts.push(`type=${topic.type}`);
  const task = topic.task;
  if (task?.start !== undefined) parts.push(`start=${task.start}`);
  if (task?.due !== undefined) parts.push(`due=${task.due}`);
  if (task?.progress !== undefined) parts.push(`progress=${task.progress}`);
  if (task?.priority !== undefined) parts.push(`priority=${task.priority}`);
  if (task?.blockedBy !== undefined && task.blockedBy.length > 0) {
    parts.push(`blocked-by=${list(task.blockedBy)}`);
  }
  if (topic.tags !== undefined && topic.tags.length > 0) {
    parts.push(`tags=${list(topic.tags.map((id) => doc.tags?.[id]?.label ?? id))}`);
  }
  if (topic.markers !== undefined && topic.markers.length > 0) {
    parts.push(
      `markers=${list(topic.markers.map((id) => doc.legend?.markers?.[id]?.label ?? id))}`,
    );
  }
  if (topic.link !== undefined) parts.push(`link=${value(topic.link.href)}`);
  if (topic.image !== undefined) parts.push('picture');
  if (topic.attachments !== undefined && topic.attachments.length > 0) {
    parts.push(`attachments=${topic.attachments.length}`);
  }
  if (topic.sources !== undefined && topic.sources.length > 0)
    parts.push(`sources=${topic.sources.length}`);
  if (hidden > 0) parts.push(`more=${hidden}`);
  return `{${parts.join(' ')}}`;
}

export function outlineOf(doc: MaporaDocument, options: OutlineOptions = {}): Outline {
  const budget = options.budget ?? 4000;
  const maxDepth = options.depth ?? Infinity;
  const children = childrenOf(doc);
  const count = (id: TopicId): number =>
    (children.get(id) ?? []).reduce((sum, child) => sum + 1 + count(child.id), 0);

  // Depth first, in the map's own order: the order it reads in.
  const order: { topic: Topic; depth: number }[] = [];
  const walk = (topic: Topic, depth: number): void => {
    order.push({ topic, depth });
    if (depth >= maxDepth) return;
    for (const child of children.get(topic.id) ?? []) walk(child, depth + 1);
  };
  const root = doc.topics.find((t) => t.id === doc.root);
  if (root !== undefined) walk(root, 0);

  let start = 0;
  if (options.from !== undefined) {
    const at = order.findIndex((entry) => entry.topic.id === options.from);
    start = at < 0 ? order.length : at;
  }

  const lines: string[] = [];
  let used = 0;
  let shown = 0;
  for (let i = start; i < order.length; i++) {
    const { topic, depth } = order[i]!;
    const hidden = depth >= maxDepth ? count(topic.id) : 0;
    const head =
      depth === 0
        ? `# ${escapeText(plain(topic))} ${attributes(doc, topic, hidden)}`
        : `${'  '.repeat(depth - 1)}- ${escapeText(plain(topic))} ${attributes(doc, topic, hidden)}`;
    const entry = [head];
    const note = topic.note?.map((run) => run.t).join('') ?? '';
    if (note.trim() !== '') {
      const indent = depth === 0 ? '' : `${'  '.repeat(depth)}`;
      for (const line of note.split(/\r\n|\r|\n/))
        entry.push(`${indent}> ${escapeText(line)}`);
    }
    const cost = tokensIn(entry.join('\n')) + 1;
    if (used + cost > budget && shown > 0) {
      return {
        text: lines.join('\n'),
        topics: shown,
        truncated: true,
        continueFrom: topic.id,
      };
    }
    lines.push(...entry);
    used += cost;
    shown++;
  }
  return { text: lines.join('\n'), topics: shown, truncated: false };
}
