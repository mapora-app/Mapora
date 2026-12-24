/**
 * Proposals: changes an agent asked for, held in the map for a person to
 * accept or reject part by part (docs/04, "Suggest mode"; ADR-0026).
 *
 * A proposal holds what was ASKED - add this branch here, rename that - not
 * the edits it would make. `planChange` turns one into edits against a
 * document, and it runs when the part is accepted, against the map as it is
 * then: that is the rebase. A field the person changed since stays changed
 * unless the part itself changes it - a part setting a task's due date leaves
 * the start date the person moved - and a branch added under a topic the
 * person has since moved goes where that topic is now. A part whose topic is
 * gone says so, and cannot be accepted.
 *
 * An agent's direct writes go through the same function, so a write and an
 * accepted proposal of it are the same edits.
 *
 * A proposal is read from a file, which anyone may have edited, so a change
 * is checked whenever it is planned - not only when it was proposed - and it
 * can only ever do what a suggesting agent could ask for: names, types,
 * notes, four task fields, the names of files it was written from, structure,
 * labelled links and links to other maps. Never a style, a web or mail
 * address, a picture, a rule.
 *
 * Pure.
 */
import type {
  ActorRef,
  MaporaDocument,
  Instant,
  PlainDate,
  ProposalPart,
  ProposedChange,
  ProposedTask,
  ProposedTopic,
  TaskFields,
  Topic,
  TopicId,
  TopicType,
} from '@mapora/schema';
import { dayFromNumber, dayNumber } from './habits.ts';
import { isRelationId, isTopicId } from './identity.ts';
import { proposedLinkProblem } from './links.ts';
import type { Operation, TopicPatch } from './operation-types.ts';
import { sourcesProblem } from './sources.ts';

/** The longest name or note a change may write. */
export const MAX_PROPOSED_TEXT = 10_000;
/** The longest link label - what the format allows any relation. */
export const MAX_LINK_LABEL = 64;
/** Most topics one added branch may hold, and most parts one proposal may have. */
export const MAX_PROPOSED_TOPICS = 1000;
/** How deep an added branch may go. */
const MAX_DEPTH = 100;

/** "Last among its subtopics": a create or move clamps it to the end. */
const LAST = Number.MAX_SAFE_INTEGER;

export const TYPES: readonly TopicType[] = [
  'topic',
  'task',
  'decision',
  'question',
  'risk',
  'idea',
  'reference',
];

/** What a planned change does, and the topics it reads or changes. */
export interface PlannedChange {
  readonly operations: readonly Operation[];
  /** If any of these changed since the agent last looked, its write is stale. */
  readonly touched: readonly TopicId[];
  /** The topics it makes, depth first. */
  readonly created: readonly TopicId[];
}

/** What planning needs of a document. */
export type PlanningView = Pick<MaporaDocument, 'root' | 'topics' | 'relations'>;

const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length <= max;

function isDate(v: unknown): v is PlainDate {
  return (
    typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    dayFromNumber(dayNumber(v as PlainDate)) === v
  );
}

function taskProblem(task: unknown, clears: boolean): string | undefined {
  if (typeof task !== 'object' || task === null || Array.isArray(task))
    return 'task must be an object';
  for (const [key, value] of Object.entries(task)) {
    if (
      value === null &&
      clears &&
      ['start', 'due', 'progress', 'priority'].includes(key)
    )
      continue;
    switch (key) {
      case 'start':
      case 'due':
        if (!isDate(value)) return `${key} must be a real date, YYYY-MM-DD`;
        break;
      case 'progress':
        if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 100)
          return 'progress must be a whole number from 0 to 100';
        break;
      case 'priority':
        if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 5)
          return 'priority must be a whole number from 1 to 5';
        break;
      default:
        return `a proposal cannot set a task's ${key}`;
    }
  }
  return undefined;
}

function topicProblem(
  topic: unknown,
  seen: Set<string>,
  depth: number,
): string | undefined {
  if (depth > MAX_DEPTH) return `a branch may be at most ${MAX_DEPTH} levels deep`;
  if (typeof topic !== 'object' || topic === null || Array.isArray(topic))
    return 'a topic must be an object';
  const t = topic as Record<string, unknown>;
  for (const key of Object.keys(t)) {
    if (
      !['id', 'text', 'type', 'note', 'task', 'sources', 'link', 'children'].includes(key)
    )
      return `a proposed topic cannot carry ${key}`;
  }
  if (typeof t['id'] !== 'string' || !isTopicId(t['id']))
    return 'a proposed topic needs a topic id';
  if (seen.has(t['id'])) return `topic ${t['id']} is proposed twice`;
  seen.add(t['id']);
  if (seen.size > MAX_PROPOSED_TOPICS)
    return `a branch may hold at most ${MAX_PROPOSED_TOPICS} topics`;
  if (!isText(t['text'], MAX_PROPOSED_TEXT))
    return `a name must be text of at most ${MAX_PROPOSED_TEXT} characters`;
  if (t['type'] !== undefined && !TYPES.includes(t['type'] as TopicType))
    return 'unknown topic type';
  if (t['note'] !== undefined && !isText(t['note'], MAX_PROPOSED_TEXT))
    return `a note must be text of at most ${MAX_PROPOSED_TEXT} characters`;
  if (t['task'] !== undefined) {
    const problem = taskProblem(t['task'], false);
    if (problem !== undefined) return problem;
  }
  if (t['sources'] !== undefined) {
    const problem = sourcesProblem(t['sources']);
    if (problem !== undefined) return problem;
  }
  if (t['link'] !== undefined) {
    const problem = proposedLinkProblem(t['link']);
    if (problem !== undefined) return problem;
  }
  if (t['children'] !== undefined) {
    if (!Array.isArray(t['children'])) return 'children must be a list';
    for (const child of t['children']) {
      const problem = topicProblem(child, seen, depth + 1);
      if (problem !== undefined) return problem;
    }
  }
  return undefined;
}

const isIndex = (v: unknown) =>
  v === undefined || (Number.isInteger(v) && (v as number) >= 0);

/** Why `change` is not a change a proposal may hold - or undefined when it is one. */
export function changeProblem(change: unknown): string | undefined {
  if (typeof change !== 'object' || change === null || Array.isArray(change))
    return 'a change must be an object';
  const c = change as Record<string, unknown>;
  const only = (...keys: string[]) => {
    const extra = Object.keys(c).find((key) => key !== 'kind' && !keys.includes(key));
    return extra === undefined
      ? undefined
      : `a ${String(c['kind'])} cannot carry ${extra}`;
  };
  const topic = (key: string) =>
    typeof c[key] === 'string' && isTopicId(c[key])
      ? undefined
      : `${key} must be a topic id`;
  switch (c['kind']) {
    case 'add':
      return (
        only('parent', 'index', 'topic') ??
        topic('parent') ??
        (isIndex(c['index']) ? undefined : 'index must be a whole number') ??
        topicProblem(c['topic'], new Set(), 1)
      );
    case 'update': {
      const problem =
        only('id', 'text', 'type', 'note', 'task', 'sources', 'link') ?? topic('id');
      if (problem !== undefined) return problem;
      if (Object.keys(c).length < 3) return 'an update must change something';
      if (c['text'] !== undefined && !isText(c['text'], MAX_PROPOSED_TEXT))
        return `a name must be text of at most ${MAX_PROPOSED_TEXT} characters`;
      if (c['type'] !== undefined && !TYPES.includes(c['type'] as TopicType))
        return 'unknown topic type';
      if (
        c['note'] !== undefined &&
        c['note'] !== null &&
        !isText(c['note'], MAX_PROPOSED_TEXT)
      )
        return `a note must be text of at most ${MAX_PROPOSED_TEXT} characters`;
      if (c['sources'] !== undefined && c['sources'] !== null) {
        const wrong = sourcesProblem(c['sources']);
        if (wrong !== undefined) return wrong;
      }
      if (c['link'] !== undefined && c['link'] !== null) {
        const wrong = proposedLinkProblem(c['link']);
        if (wrong !== undefined) return wrong;
      }
      return c['task'] === undefined ? undefined : taskProblem(c['task'], true);
    }
    case 'move':
      return (
        only('id', 'parent', 'index') ??
        topic('id') ??
        topic('parent') ??
        (isIndex(c['index']) ? undefined : 'index must be a whole number')
      );
    case 'delete':
      return only('id') ?? topic('id');
    case 'link': {
      const problem = only('id', 'from', 'to', 'label') ?? topic('from') ?? topic('to');
      if (problem !== undefined) return problem;
      if (typeof c['id'] !== 'string' || !isRelationId(c['id']))
        return 'a link needs a relation id';
      const label = c['label'];
      if (
        typeof label !== 'string' ||
        label.trim() === '' ||
        label.length > MAX_LINK_LABEL
      )
        return `a link's label must say what it means, in at most ${MAX_LINK_LABEL} characters`;
      return undefined;
    }
    default:
      return 'unknown kind of change';
  }
}

/** Task fields after `change` over `current`: a value sets, null clears, absent leaves. */
function taskAfter(
  current: TaskFields | undefined,
  change: ProposedTask,
): TaskFields | undefined {
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(change)) {
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return Object.keys(next).length > 0 ? (next as TaskFields) : undefined;
}

function newTopicPatch(topic: ProposedTopic): TopicPatch {
  const task = topic.task === undefined ? undefined : taskAfter(undefined, topic.task);
  return {
    text: [{ t: topic.text }],
    // A topic given task fields and no type is a task.
    ...(topic.type !== undefined
      ? { type: topic.type }
      : task !== undefined
        ? { type: 'task' as const }
        : {}),
    ...(topic.note !== undefined && topic.note.trim() !== ''
      ? { note: [{ t: topic.note }] }
      : {}),
    ...(task !== undefined ? { task } : {}),
    ...(topic.sources !== undefined ? { sources: topic.sources } : {}),
    ...(topic.link !== undefined ? { link: topic.link } : {}),
  };
}

function subtreeOf(topics: readonly Topic[], root: TopicId): TopicId[] {
  const children = new Map<TopicId, TopicId[]>();
  for (const t of topics) {
    if (t.parent !== null)
      children.set(t.parent, [...(children.get(t.parent) ?? []), t.id]);
  }
  const out: TopicId[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const id = stack.pop()!;
    out.push(id);
    stack.push(...(children.get(id) ?? []));
  }
  return out;
}

/**
 * The edits `change` makes to `doc` - or why it cannot be made to it. Run
 * when a part is accepted, against the map as it is then.
 */
export function planChange(
  doc: PlanningView,
  change: ProposedChange,
): PlannedChange | { readonly refused: string } {
  const problem = changeProblem(change);
  if (problem !== undefined) return { refused: problem };
  const topics = new Map(doc.topics.map((t) => [t.id, t]));
  const gone = (id: TopicId) => ({ refused: `topic ${id} is not in the map` });

  switch (change.kind) {
    case 'add': {
      if (!topics.has(change.parent)) return gone(change.parent);
      const operations: Operation[] = [];
      const created: TopicId[] = [];
      let clash: TopicId | undefined;
      const add = (topic: ProposedTopic, parent: TopicId, index: number) => {
        if (topics.has(topic.id)) clash ??= topic.id;
        created.push(topic.id);
        operations.push({
          op: 'createTopic',
          id: topic.id,
          parent,
          index,
          patch: newTopicPatch(topic),
        });
        (topic.children ?? []).forEach((child, i) => add(child, topic.id, i));
      };
      add(change.topic, change.parent, change.index ?? LAST);
      if (clash !== undefined) return { refused: `topic ${clash} is already in the map` };
      return { operations, touched: [change.parent], created };
    }
    case 'update': {
      const topic = topics.get(change.id);
      if (topic === undefined) return gone(change.id);
      const patch: TopicPatch = {
        ...(change.text !== undefined ? { text: [{ t: change.text }] } : {}),
        ...(change.type !== undefined ? { type: change.type } : {}),
        ...(change.note === null
          ? { note: undefined }
          : change.note !== undefined
            ? { note: [{ t: change.note }] }
            : {}),
        // Over the task as it is NOW: what the person set since stays.
        ...(change.task !== undefined
          ? { task: taskAfter(topic.task, change.task) }
          : {}),
        ...(change.sources !== undefined ? { sources: change.sources ?? undefined } : {}),
        ...(change.link !== undefined ? { link: change.link ?? undefined } : {}),
      };
      return {
        operations: [{ op: 'patchTopic', id: topic.id, patch }],
        touched: [topic.id],
        created: [],
      };
    }
    case 'move': {
      const topic = topics.get(change.id);
      if (topic === undefined) return gone(change.id);
      if (!topics.has(change.parent)) return gone(change.parent);
      if (topic.parent === null) return { refused: 'the central topic cannot move' };
      if (subtreeOf(doc.topics, topic.id).includes(change.parent)) {
        return { refused: 'a topic cannot move under itself or anything under it' };
      }
      return {
        operations: [
          {
            op: 'moveTopic',
            id: topic.id,
            parent: change.parent,
            index: change.index ?? LAST,
          },
        ],
        touched: [topic.id, change.parent, topic.parent],
        created: [],
      };
    }
    case 'delete': {
      const topic = topics.get(change.id);
      if (topic === undefined) return gone(change.id);
      if (topic.parent === null)
        return { refused: 'the central topic cannot be deleted' };
      return {
        operations: [{ op: 'deleteSubtree', id: topic.id }],
        // Everything that goes: a subtopic someone added since is a reason to stop.
        touched: [...subtreeOf(doc.topics, topic.id), topic.parent],
        created: [],
      };
    }
    case 'link': {
      if (!topics.has(change.from)) return gone(change.from);
      if (!topics.has(change.to)) return gone(change.to);
      if (change.from === change.to)
        return { refused: 'a topic cannot be linked to itself' };
      if ((doc.relations ?? []).some((r) => r.id === change.id)) {
        return { refused: `link ${change.id} is already in the map` };
      }
      return {
        operations: [
          {
            op: 'addRelation',
            relation: {
              id: change.id,
              from: change.from,
              to: change.to,
              label: change.label.trim(),
            },
          },
        ],
        touched: [change.from, change.to],
        created: [],
      };
    }
  }
}

/** The topics a change makes. */
export function createdBy(change: ProposedChange): TopicId[] {
  if (change.kind !== 'add') return [];
  const out: TopicId[] = [];
  const walk = (topic: ProposedTopic) => {
    out.push(topic.id);
    for (const child of topic.children ?? []) walk(child);
  };
  walk(change.topic);
  return out;
}

/** The topics a change needs to be there already: where it adds, what it changes. */
export function referencedBy(change: ProposedChange): TopicId[] {
  switch (change.kind) {
    case 'add':
      return [change.parent];
    case 'update':
    case 'delete':
      return [change.id];
    case 'move':
      return [change.id, change.parent];
    case 'link':
      return [change.from, change.to];
  }
}

/** One part of one proposal, by where it is. */
export interface PartRef {
  readonly proposal: string;
  readonly part: number;
}

export interface PendingPart extends PartRef {
  readonly by: ActorRef;
  readonly at: Instant;
  readonly change: ProposedChange;
}

/** Every part still waiting, oldest proposal first, in each one's own order. */
export function pendingParts(doc: Pick<MaporaDocument, 'proposals'>): PendingPart[] {
  const out: PendingPart[] = [];
  const proposals = Object.entries(doc.proposals ?? {}).sort(([a, p], [b, q]) =>
    p.at < q.at ? -1 : p.at > q.at ? 1 : a < b ? -1 : 1,
  );
  for (const [id, proposal] of proposals) {
    proposal.parts.forEach((part: ProposalPart, index) => {
      if (part.outcome === undefined) {
        out.push({
          proposal: id,
          part: index,
          by: proposal.by,
          at: proposal.at,
          change: part.change,
        });
      }
    });
  }
  return out;
}

/** How long a settled proposal stays, so its agent can see how it went. */
export const SETTLED_KEPT_DAYS = 30;

/** Every part settled, the last more than `SETTLED_KEPT_DAYS` before `at`. */
export function settledLongAgo(
  proposal: {
    readonly parts: readonly {
      readonly outcome?: string;
      readonly settledAt?: Instant;
    }[];
  },
  at: Instant,
): boolean {
  let last = '';
  for (const part of proposal.parts) {
    if (part.outcome === undefined || part.settledAt === undefined) return false;
    if (part.settledAt > last) last = part.settledAt;
  }
  return Date.parse(at) - Date.parse(last) > SETTLED_KEPT_DAYS * 86_400_000;
}

/** A person, not an agent or a rule: who may accept or reject a proposal. */
export function isPerson(actor: ActorRef): boolean {
  return actor.startsWith('user:') || actor.startsWith('local:');
}
