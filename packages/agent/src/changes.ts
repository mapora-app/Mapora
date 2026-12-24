/**
 * What changed between two versions of a map, topic by topic - what
 * `diff_since` hands an agent so it can act on what a person changed rather
 * than re-reading the map and guessing (docs/05: "the tool that makes the
 * whole thesis work").
 *
 * Who made each change comes from the topic's provenance - stamped from the
 * writer's identity, never from anything the writer said (rule 5).
 */
import type {
  ActorRef,
  MaporaDocument,
  Proposal,
  ProposalOutcome,
  ProposedChange,
  ProposedTopic,
  Relation,
  Topic,
  TopicId,
} from '@mapora/core';
import { escapeText } from './outline.ts';

export type ChangeKind =
  'added' | 'removed' | 'renamed' | 'moved' | 'reordered' | 'changed';

export interface TopicChange {
  readonly kind: ChangeKind;
  readonly id: TopicId;
  /** The topic's name now - or, removed, as it was. */
  readonly text: string;
  readonly before?: string;
  /** For `added` and `moved`: where it is now; for `moved`, `from` is where it was. */
  readonly parent?: TopicId | null;
  readonly from?: TopicId | null;
  /** For `changed`: which of its fields. */
  readonly fields?: readonly string[];
  readonly by?: ActorRef;
}

export interface RelationChange {
  readonly kind: 'linked' | 'unlinked' | 'relabelled';
  readonly relation: Relation;
}

/** A part of the agent's own proposal, settled since. */
export interface SettledPart {
  readonly proposal: string;
  /** From 1, as `get_proposals` numbers them. */
  readonly part: number;
  /** `undone`: a direct change of its own that a person took back. */
  readonly outcome: ProposalOutcome | 'undone';
  readonly by?: ActorRef;
  /** What was undone, in a line. */
  readonly what?: string;
}

export interface Changes {
  readonly topics: readonly TopicChange[];
  readonly relations: readonly RelationChange[];
  readonly settled: readonly SettledPart[];
}

const plain = (topic: Topic) => topic.text.map((run) => run.t).join('');

/** The fields a change is reported in. Provenance and order are how, not what. */
const FIELDS = [
  'type',
  'task',
  'tags',
  'markers',
  'fields',
  'note',
  'link',
  'image',
  'attachments',
  'sources',
  'collapsed',
  'rollup',
  'style',
  'ext',
] as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** `mine`: whose proposals' settled parts to report. */
export function changesBetween(
  before: MaporaDocument,
  after: MaporaDocument,
  mine?: ActorRef,
): Changes {
  const old = new Map(before.topics.map((t) => [t.id, t]));
  const now = new Map(after.topics.map((t) => [t.id, t]));
  const topics: TopicChange[] = [];
  for (const topic of after.topics) {
    const by = topic.provenance?.changedBy;
    const was = old.get(topic.id);
    const who = by === undefined ? {} : { by };
    if (was === undefined) {
      topics.push({
        kind: 'added',
        id: topic.id,
        text: plain(topic),
        parent: topic.parent,
        ...who,
      });
      continue;
    }
    if (plain(was) !== plain(topic)) {
      topics.push({
        kind: 'renamed',
        id: topic.id,
        text: plain(topic),
        before: plain(was),
        ...who,
      });
    }
    if (was.parent !== topic.parent) {
      topics.push({
        kind: 'moved',
        id: topic.id,
        text: plain(topic),
        from: was.parent,
        parent: topic.parent,
        ...who,
      });
    } else if (was.order !== topic.order) {
      topics.push({ kind: 'reordered', id: topic.id, text: plain(topic), ...who });
    }
    const fields = FIELDS.filter((field) => !same(was[field], topic[field]));
    if (fields.length > 0) {
      topics.push({ kind: 'changed', id: topic.id, text: plain(topic), fields, ...who });
    }
  }
  for (const topic of before.topics) {
    if (!now.has(topic.id))
      topics.push({ kind: 'removed', id: topic.id, text: plain(topic) });
  }

  const oldRelations = new Map((before.relations ?? []).map((r) => [r.id, r]));
  const newRelations = new Map((after.relations ?? []).map((r) => [r.id, r]));
  const relations: RelationChange[] = [];
  for (const relation of newRelations.values()) {
    const was = oldRelations.get(relation.id);
    if (was === undefined) relations.push({ kind: 'linked', relation });
    else if (
      was.label !== relation.label ||
      was.from !== relation.from ||
      was.to !== relation.to
    ) {
      relations.push({ kind: 'relabelled', relation });
    }
  }
  for (const relation of oldRelations.values()) {
    if (!newRelations.has(relation.id)) relations.push({ kind: 'unlinked', relation });
  }

  const settled: SettledPart[] = [];
  for (const [id, proposal] of Object.entries(after.proposals ?? {})) {
    if (mine === undefined || proposal.by !== mine) continue;
    const was = before.proposals?.[id];
    proposal.parts.forEach((part, i) => {
      if (part.outcome === undefined || was?.parts[i]?.outcome !== undefined) return;
      settled.push({
        proposal: id,
        part: i + 1,
        outcome: part.outcome,
        ...(part.settledBy !== undefined ? { by: part.settledBy } : {}),
      });
    });
  }
  // Its direct changes a person took back: not to be made again unasked.
  for (const [id, write] of Object.entries(after.written ?? {})) {
    if (mine === undefined || write.by !== mine) continue;
    const was = before.written?.[id];
    write.parts.forEach((part, i) => {
      if (
        part.outcome !== 'undone' ||
        part.settledBy === mine ||
        was?.parts[i]?.outcome !== undefined
      )
        return;
      settled.push({
        proposal: id,
        part: i + 1,
        outcome: 'undone',
        ...(part.settledBy !== undefined ? { by: part.settledBy } : {}),
        what: describeChange(part.change),
      });
    });
  }
  return { topics, relations, settled };
}

/** The topics a change is about - for telling whether a write's targets changed. */
export function topicsIn(changes: Changes): Set<TopicId> {
  const ids = new Set<TopicId>();
  for (const change of changes.topics) {
    ids.add(change.id);
    if (change.parent) ids.add(change.parent);
    if (change.from) ids.add(change.from);
  }
  for (const { relation } of changes.relations) {
    ids.add(relation.from);
    ids.add(relation.to);
  }
  return ids;
}

/** One line a change. Names are escaped like the outline's: text, never structure. */
export function describeChanges(changes: Changes): string {
  const name = (text: string) => `"${escapeText(text)}"`;
  const who = (change: TopicChange) =>
    change.by === undefined ? '' : ` by ${change.by}`;
  const lines = changes.topics.map((change) => {
    switch (change.kind) {
      case 'added':
        return `+ added ${name(change.text)} {#${change.id}} under {#${change.parent}}${who(change)}`;
      case 'removed':
        return `- removed ${name(change.text)} {#${change.id}}`;
      case 'renamed':
        return `~ renamed {#${change.id}} from ${name(change.before ?? '')} to ${name(change.text)}${who(change)}`;
      case 'moved':
        return `~ moved ${name(change.text)} {#${change.id}} from under {#${change.from}} to under {#${change.parent}}${who(change)}`;
      case 'reordered':
        return `~ reordered ${name(change.text)} {#${change.id}} among its siblings${who(change)}`;
      case 'changed':
        return `~ changed ${(change.fields ?? []).join(', ')} of ${name(change.text)} {#${change.id}}${who(change)}`;
    }
  });
  for (const { kind, relation } of changes.relations) {
    lines.push(
      `${kind === 'unlinked' ? '-' : kind === 'linked' ? '+' : '~'} ${kind} {#${relation.from}} -> {#${relation.to}} ${name(relation.label)}`,
    );
  }
  for (const s of changes.settled) {
    const by = s.by === undefined ? '' : ` by ${s.by}`;
    lines.push(
      s.outcome === 'undone'
        ? `* your direct change ${s.proposal} part ${s.part} was undone${by}: ${s.what ?? ''}`
        : `* your proposal ${s.proposal} part ${s.part}: ${s.outcome}${by}`,
    );
  }
  return lines.length === 0 ? '(nothing changed)' : lines.join('\n');
}

/** One line a change asks for. Names are escaped like the outline's. */
export function describeChange(change: ProposedChange): string {
  const name = (text: string) => `"${escapeText(text)}"`;
  const count = (topic: ProposedTopic): number =>
    1 + (topic.children ?? []).reduce((n, child) => n + count(child), 0);
  switch (change.kind) {
    case 'add': {
      const n = count(change.topic);
      return `add ${name(change.topic.text)} {#${change.topic.id}}${n > 1 ? ` with ${n - 1} under it` : ''} under {#${change.parent}}`;
    }
    case 'update': {
      const what = [
        ...(change.text !== undefined ? [`name to ${name(change.text)}`] : []),
        ...(change.type !== undefined ? [`type to ${change.type}`] : []),
        ...(change.note === null
          ? ['note cleared']
          : change.note !== undefined
            ? ['note']
            : []),
        ...(change.sources === null
          ? ['sources cleared']
          : change.sources !== undefined
            ? [
                `checked against ${change.sources.length} source${change.sources.length === 1 ? '' : 's'}`,
              ]
            : []),
        ...(change.link === null
          ? ['link taken off']
          : change.link !== undefined
            ? [`link to ${escapeText(change.link.href)}`]
            : []),
        ...Object.entries(change.task ?? {}).map(([k, v]) =>
          v === null ? `${k} cleared` : `${k} to ${String(v)}`,
        ),
      ];
      return `change {#${change.id}}: ${what.join(', ')}`;
    }
    case 'move':
      return `move {#${change.id}} under {#${change.parent}}`;
    case 'delete':
      return `delete {#${change.id}} and all under it`;
    case 'link':
      return `link {#${change.from}} -> {#${change.to}} ${name(change.label)}`;
  }
}

/** The agent's proposals, each part with how it went. */
export function describeProposals(
  proposals: readonly (readonly [string, Proposal])[],
): string {
  if (proposals.length === 0) return '(no proposals)';
  return proposals
    .map(([id, proposal]) =>
      [
        `${id} at ${proposal.at}`,
        ...proposal.parts.map(
          (part, i) =>
            `  ${i + 1}. ${part.outcome === undefined ? 'waiting' : `${part.outcome}${part.settledBy === undefined ? '' : ` by ${part.settledBy}`}`}: ${describeChange(part.change)}`,
        ),
      ].join('\n'),
    )
    .join('\n');
}
