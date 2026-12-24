/**
 * Suggestions: agents' proposals as the app shows them (ADR-0026). What each
 * waiting part would do, in words; the topics it would add, drawn where they
 * would go, pale and dashed; and the edits that accept or reject it.
 *
 * A part can need another: a topic added under a topic that is itself only
 * proposed, a link to one. Accepting it accepts what it needs first, and
 * rejecting a part rejects every part that needs it, since none of them
 * could ever be made - each in one step, which one Ctrl+Z undoes.
 *
 * The parts are tried in order against a draft of the map - the map with
 * every part before them in - so a part that cannot be made, its topic gone
 * since it was proposed, is known before anyone presses Accept, and says why.
 *
 * A proposed topic is drawn under an id no real topic has - `suggested::`
 * and its own - so the map treats it as it treats a linked map's topics:
 * there to look at, never to edit, save or merge.
 *
 * Pure: tested in Node.
 */
import {
  apply,
  createdBy,
  pendingParts,
  planChange,
  referencedBy,
  revealInvisible,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Operation,
  type PartRef,
  type PendingPart,
  type ProposalId,
  type ProposedChange,
  type ProposedTopic,
  type Topic,
  type TopicId,
} from '@mapora/core';
import { SHOWN_SEPARATOR } from './expansion.ts';

const PREFIX = `suggested${SHOWN_SEPARATOR}`;

/** The id a proposed topic is drawn under. */
export function suggestedId(id: TopicId): TopicId {
  return `${PREFIX}${id}` as TopicId;
}

/** The proposed topic a drawn id stands for, if it is one. */
export function suggestedOrigin(id: string): TopicId | undefined {
  return id.startsWith(PREFIX) ? (id.slice(PREFIX.length) as TopicId) : undefined;
}

export interface Suggestion extends PendingPart {
  /** What it would do, in words - names as the map has them, nothing hidden. */
  readonly text: string;
  /** The topic to show for it: one it adds (drawn), or the one it changes. */
  readonly target: TopicId;
  /** Waiting parts it needs made first - transitively, in the order to make them. */
  readonly needs: readonly PartRef[];
  /** Why it cannot be made now, when it cannot. */
  readonly problem?: string;
}

/** Everything the app shows of the map's waiting parts. */
export interface Suggestions {
  readonly list: readonly Suggestion[];
  /** The map with every part that can be made in it: where proposed topics would go. */
  readonly draft: MaporaDocument;
}

const same = (a: PartRef, b: PartRef) => a.proposal === b.proposal && a.part === b.part;
const key = (r: PartRef) => `${r.proposal}/${r.part}`;

/** A name to show: invisible characters made visible, long names cut short. */
function quoted(raw: string): string {
  const text = revealInvisible(raw).trim() || 'Untitled';
  return `“${text.length > 60 ? `${text.slice(0, 59)}…` : text}”`;
}

/** Where a link leads, whole: a person accepting one sees what they accept. */
const place = (href: string) => revealInvisible(href);

/** Every map the topics of a proposed branch link to. */
function linksIn(topic: ProposedTopic): string[] {
  return [
    ...(topic.link === undefined ? [] : [place(topic.link.href)]),
    ...(topic.children ?? []).flatMap(linksIn),
  ];
}

function describe(change: ProposedChange, topics: ReadonlyMap<TopicId, Topic>): string {
  const name = (id: TopicId) => {
    const topic = topics.get(id);
    return topic === undefined ? 'a topic' : quoted(topic.text.map((r) => r.t).join(''));
  };
  switch (change.kind) {
    case 'add': {
      const n = createdBy(change).length;
      const links = linksIn(change.topic);
      return `Add ${quoted(change.topic.text)}${n > 1 ? ` and ${n - 1} under it` : ''} under ${name(change.parent)}${links.length === 0 ? '' : `, linked to ${links.length === 1 ? 'the map' : 'the maps'} ${links.join(', ')}`}`;
    }
    case 'update': {
      const what: string[] = [];
      if (change.text !== undefined) what.push(`rename to ${quoted(change.text)}`);
      if (change.type !== undefined)
        what.push(`make it ${/^[aeiou]/.test(change.type) ? 'an' : 'a'} ${change.type}`);
      if (change.note === null) what.push('clear the note');
      else if (change.note !== undefined) what.push('write a new note');
      if (change.sources === null) what.push('clear its sources');
      else if (change.sources !== undefined) {
        const [first] = change.sources;
        const more = change.sources.length - 1;
        what.push(
          `checked against ${revealInvisible(first?.path ?? '')}${more > 0 ? ` and ${more} more` : ''}`,
        );
      }
      if (change.link !== undefined) {
        const had = topics.get(change.id)?.link?.href;
        if (change.link === null)
          what.push(`take off its link${had === undefined ? '' : ` to ${place(had)}`}`);
        else
          what.push(
            `link it to the map ${place(change.link.href)}${had === undefined ? '' : `, in place of ${place(had)}`}`,
          );
      }
      for (const [field, value] of Object.entries(change.task ?? {})) {
        const label = field === 'progress' ? 'done' : field;
        if (value === null) what.push(`clear the ${label}`);
        else
          what.push(
            `${label} ${field === 'progress' ? `${String(value)}%` : String(value)}`,
          );
      }
      return `${name(change.id)}: ${what.join(', ')}`;
    }
    case 'move':
      return `Move ${name(change.id)} under ${name(change.parent)}`;
    case 'delete': {
      let n = 0;
      const walk = (id: TopicId) => {
        n++;
        for (const t of topics.values()) if (t.parent === id) walk(t.id);
      };
      if (topics.has(change.id)) walk(change.id);
      return `Delete ${name(change.id)}${n > 1 ? ` and ${n - 1} under it` : ''}`;
    }
    case 'link':
      return `Link ${name(change.from)} to ${name(change.to)}: ${quoted(change.label).slice(1, -1)}`;
  }
}

/** Who the draft's edits are stamped as: no one sees it, nothing saves it. */
const DRAFTING = {
  actor: 'local:draft' as ActorRef,
  at: '1970-01-01T00:00:00.000Z' as Instant,
};

/**
 * The map's waiting parts, oldest proposal first, each with what it needs
 * and whether it can be made - tried in order against a draft of the map.
 */
export function suggestionsOf(doc: MaporaDocument): Suggestions {
  const pending = pendingParts(doc);
  if (pending.length === 0) return { list: [], draft: doc };
  const live = new Set(doc.topics.map((t) => t.id));
  const maker = new Map<TopicId, PartRef>();
  for (const p of pending) for (const id of createdBy(p.change)) maker.set(id, p);

  const needsOf = (part: PendingPart): PartRef[] => {
    const out: PartRef[] = [];
    const visit = (p: PartRef, path: Set<string>) => {
      const one = pending.find((q) => same(q, p));
      if (one === undefined || path.has(key(p))) return;
      path.add(key(p));
      for (const id of referencedBy(one.change)) {
        const needed = live.has(id) ? undefined : maker.get(id);
        if (needed === undefined || same(needed, part)) continue;
        visit(needed, path);
        if (!out.some((r) => same(r, needed))) out.push(needed);
      }
    };
    visit(part, new Set());
    return out;
  };

  let draft = doc;
  const list: Suggestion[] = [];
  const own = doc.topics.map((t): [TopicId, Topic] => [t.id, t]);
  for (const part of pending) {
    // A topic by its name in the map - not as a part still waiting would
    // rename it - and a proposed one by the name it was proposed with.
    const before = new Map([
      ...draft.topics.map((t): [TopicId, Topic] => [t.id, t]),
      ...own,
    ]);
    const planned = planChange(draft, part.change);
    let problem: string | undefined;
    if ('refused' in planned) {
      problem = planned.refused;
    } else {
      const result = apply(draft, planned.operations, DRAFTING);
      if (result.ok) draft = result.document;
      else problem = result.error.message;
    }
    const target =
      part.change.kind === 'add'
        ? suggestedId(part.change.topic.id)
        : part.change.kind === 'link'
          ? part.change.from
          : part.change.id;
    list.push({
      ...part,
      text: describe(part.change, before),
      target:
        !live.has(target) && suggestedOrigin(target) === undefined
          ? suggestedId(target)
          : target,
      needs: needsOf(part),
      ...(problem !== undefined ? { problem } : {}),
    });
  }
  return { list, draft };
}

/** Sorts after any order key a map makes, so proposed topics come after a topic's own. */
const AFTER_OWN = '~';

/**
 * The map as shown: `doc` with every proposed topic that can be made drawn
 * under its parent - a real topic, or another proposed one - after the
 * parent's own subtopics.
 */
export function composeSuggested(
  doc: MaporaDocument,
  suggestions: Suggestions,
): MaporaDocument {
  if (suggestions.list.length === 0) return doc;
  const live = new Set(doc.topics.map((t) => t.id));
  const added = suggestions.draft.topics.filter((t) => !live.has(t.id));
  if (added.length === 0) return doc;
  const ghosts = added.map((topic): Topic => {
    const { provenance: _p, ...rest } = topic;
    const underOwn = topic.parent !== null && live.has(topic.parent);
    return {
      ...rest,
      id: suggestedId(topic.id),
      parent: underOwn ? topic.parent : suggestedId(topic.parent!),
      order: (underOwn ? AFTER_OWN + topic.order : topic.order) as Topic['order'],
    };
  });
  return { ...doc, topics: [...doc.topics, ...ghosts] };
}

/** The waiting part a topic on the map is about: one it adds, or the first that changes it. */
export function suggestionFor(
  suggestions: Suggestions,
  id: TopicId | undefined,
): Suggestion | undefined {
  if (id === undefined) return undefined;
  const origin = suggestedOrigin(id);
  return suggestions.list.find((s) =>
    origin !== undefined ? createdBy(s.change).includes(origin) : s.target === id,
  );
}

/** Every waiting part about a topic on the map: the one that adds it, and each that changes it. */
export function suggestionsAt(
  suggestions: Suggestions,
  id: TopicId | undefined,
): Suggestion[] {
  if (id === undefined) return [];
  const origin = suggestedOrigin(id);
  return suggestions.list.filter((s) =>
    origin !== undefined
      ? createdBy(s.change).includes(origin) || s.target === id
      : s.target === id,
  );
}

/**
 * The parts in the order the pane lists them: each proposal's together,
 * proposals in the order their first part arrived.
 */
export function inListOrder(suggestions: Suggestions): Suggestion[][] {
  const groups = new Map<string, Suggestion[]>();
  for (const s of suggestions.list)
    groups.set(s.proposal, [...(groups.get(s.proposal) ?? []), s]);
  return [...groups.values()];
}

const settle = (
  refs: readonly PartRef[],
  outcome: 'accepted' | 'rejected',
): Operation[] =>
  refs.map((r) => ({
    op: 'settle',
    id: r.proposal as ProposalId,
    parts: [r.part],
    outcome,
  }));

/** Accept `refs`, each after what it needs - in one step. Parts that cannot be made are left out. */
export function acceptOperations(
  suggestions: Suggestions,
  refs: readonly PartRef[],
): Operation[] {
  const order: PartRef[] = [];
  const add = (r: PartRef) => {
    if (!order.some((o) => same(o, r))) order.push(r);
  };
  for (const ref of refs) {
    const s = suggestions.list.find((x) => same(x, ref));
    if (s === undefined || s.problem !== undefined) continue;
    if (
      s.needs.some((n) => suggestions.list.find((x) => same(x, n))?.problem !== undefined)
    )
      continue;
    s.needs.forEach(add);
    add(s);
  }
  return settle(order, 'accepted');
}

/** Reject `refs`, and every waiting part that needs one of them - in one step. */
export function rejectOperations(
  suggestions: Suggestions,
  refs: readonly PartRef[],
): Operation[] {
  const out: PartRef[] = [];
  for (const ref of refs) if (!out.some((o) => same(o, ref))) out.push(ref);
  for (const s of suggestions.list) {
    if (out.some((o) => same(o, s))) continue;
    if (s.needs.some((n) => out.some((o) => same(o, n)))) out.push(s);
  }
  return settle(
    out.filter((r) => suggestions.list.some((s) => same(s, r))),
    'rejected',
  );
}

/** The parts the same accept or reject would also settle - for saying so on the button. */
export function alsoSettled(
  suggestions: Suggestions,
  ref: PartRef,
  outcome: 'accepted' | 'rejected',
): number {
  const ops =
    outcome === 'accepted'
      ? acceptOperations(suggestions, [ref])
      : rejectOperations(suggestions, [ref]);
  return Math.max(0, ops.length - 1);
}
