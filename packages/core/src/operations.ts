/**
 * The single mutation path. See docs/01-architecture.md, "Single mutation path".
 *
 * The model exposes no setters. Every change to a document - from the UI, an
 * importer, an agent, a rule, or an undo - is an operation applied through
 * `apply`. The consequence is that undo, provenance, collaboration, agent
 * writes, audit and suggest mode are all the SAME mechanism: none can be
 * retrofitted, and none can be forgotten for a new feature, because there is no
 * other way to change a document.
 *
 * `apply` is atomic: either every operation lands or none does. It returns the
 * INVERSE operations alongside the new document, which is what makes undo exact
 * rather than reconstructed.
 *
 * Pure, like everything in this package: the actor, the timestamp and every id
 * arrive as parameters.
 */
import {
  FIELDS_VERSION,
  FILES_VERSION,
  HABIT_GOALS_VERSION,
  LINKS_VERSION,
  PROPOSALS_VERSION,
  SOURCES_VERSION,
  TIME_VERSION,
  VIEWS_VERSION,
  PROPOSED_LINKS_VERSION,
  WRITTEN_VERSION,
  type ActorRef,
  type ProposedChange,
  type ProposedTopic,
  type Written,
  type WrittenPart,
  type MaporaDocument,
  type FieldDefinition,
  type FieldValue,
  type Instant,
  type MarkerLegendEntry,
  type Proposal,
  type ProposalId,
  type SavedView,
  type Provenance,
  type Relation,
  type RelationId,
  type Tag,
  type Topic,
  type TopicId,
} from '@mapora/schema';
import { findViolations, type Violation } from './invariants.ts';
import { orderKeyAt } from './order.ts';
import {
  MAX_PROPOSED_TOPICS,
  changeProblem,
  isPerson,
  planChange,
  settledLongAgo,
} from './proposals.ts';
import { MAX_WRITTEN, beforeFrom, planUndo } from './written.ts';

export interface OpContext {
  readonly actor: ActorRef;
  readonly at: Instant;
  /** Groups operations so one agent session can be rolled back in one step. */
  readonly session?: string;
  /**
   * Who wrote what is being applied, when that is not the actor: the agent
   * whose proposal a person accepts. A topic it makes is created by the agent
   * and changed by the person.
   */
  readonly author?: ActorRef;
}

export type { Operation, RelationPatch, TopicPatch } from './operation-types.ts';
import type { Operation, RelationPatch, TopicPatch } from './operation-types.ts';

export type OpErrorCode =
  | 'unknown-topic'
  | 'unknown-relation'
  | 'duplicate-id'
  | 'cycle'
  | 'root-immutable'
  | 'bad-index'
  | 'invariant'
  | 'proposal';

export interface OpError {
  readonly code: OpErrorCode;
  readonly message: string;
  readonly operation?: Operation;
  readonly violations?: readonly Violation[];
}

/**
 * Something defined but surprising happened, and the user should be told.
 * An undo that silently lands somewhere unexpected is how trust is lost.
 */
export interface Adjustment {
  readonly kind: 'reparented' | 'relation-dropped' | 'blocked-by-dropped';
  readonly detail: string;
}

export interface ApplyOk {
  readonly ok: true;
  readonly document: MaporaDocument;
  /** Apply these to undo exactly what was just done. */
  readonly inverse: readonly Operation[];
  readonly adjustments: readonly Adjustment[];
}

export type ApplyResult = ApplyOk | { readonly ok: false; readonly error: OpError };

export interface ApplyOptions {
  /**
   * Check every invariant on the result. Default true: a rejected operation is
   * cheaper than a document that serialises today and fails to open later.
   * The escape hatch exists for hot paths measured against gate 9.
   */
  readonly validate?: boolean;
}

interface Working {
  readonly topics: Map<TopicId, Topic>;
  readonly relations: Map<RelationId, Relation>;
  readonly root: TopicId;
  readonly adjustments: Adjustment[];
  readonly tags: Map<string, Tag>;
  readonly markers: Map<string, MarkerLegendEntry>;
  readonly fields: Map<string, FieldDefinition>;
  readonly proposals: Map<string, Proposal>;
  readonly written: Map<string, Written>;
  readonly views: Map<string, SavedView>;
  formatVersion: string;
  /**
   * A definition changed. Only then are `tags` and `legend` rebuilt on the way
   * out - otherwise a document holding an empty `tags: {}` would lose it to
   * the first unrelated edit, and its file would change for no reason.
   */
  definitionsChanged: boolean;
  /** The same for proposals: only then is `proposals` rebuilt. */
  proposalsChanged: boolean;
  /** And for the record of direct changes. */
  writtenChanged: boolean;
  /** And for saved views. */
  viewsChanged: boolean;
}

function load(doc: MaporaDocument): Working {
  return {
    topics: new Map(doc.topics.map((t) => [t.id, t])),
    relations: new Map((doc.relations ?? []).map((r) => [r.id, r])),
    root: doc.root,
    adjustments: [],
    tags: new Map(Object.entries(doc.tags ?? {})),
    markers: new Map(Object.entries(doc.legend?.markers ?? {})),
    fields: new Map(Object.entries(doc.fields ?? {})),
    proposals: new Map(Object.entries(doc.proposals ?? {})),
    written: new Map(Object.entries(doc.written ?? {})),
    views: new Map(Object.entries(doc.views ?? {})),
    formatVersion: doc.formatVersion,
    definitionsChanged: false,
    proposalsChanged: false,
    writtenChanged: false,
    viewsChanged: false,
  };
}

function unload(doc: MaporaDocument, working: Working): MaporaDocument {
  const topics = [...working.topics.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const relations = [...working.relations.values()].sort((a, b) =>
    a.id < b.id ? -1 : 1,
  );
  const { proposals: _proposals, written: _written, views: _views, ...bare } = doc;
  const out: MaporaDocument = {
    ...bare,
    ...(!working.proposalsChanged && doc.proposals !== undefined
      ? { proposals: doc.proposals }
      : {}),
    ...(!working.writtenChanged && doc.written !== undefined
      ? { written: doc.written }
      : {}),
    ...(!working.viewsChanged && doc.views !== undefined ? { views: doc.views } : {}),
    // Raised by a definition, or by a value only a newer version has - a day
    // ticked twice. Never lowered, so the same as `doc`'s unless raised.
    formatVersion: working.formatVersion,
    topics,
    ...(doc.relations !== undefined || relations.length > 0 ? { relations } : {}),
    // None left is no field at all, as the CRDT projects it.
    ...(working.proposalsChanged && working.proposals.size > 0
      ? { proposals: Object.fromEntries(working.proposals) }
      : {}),
    ...(working.writtenChanged && working.written.size > 0
      ? { written: Object.fromEntries(working.written) }
      : {}),
    ...(working.viewsChanged && working.views.size > 0
      ? { views: Object.fromEntries(working.views) }
      : {}),
  };
  if (!working.definitionsChanged) return out;

  // An empty vocabulary is no field at all, not `{}`: the CRDT projects it
  // that way, and the two must agree byte for byte.
  const { tags: _tags, legend: _legend, fields: _fields, ...rest } = out;
  const legendRest: Record<string, unknown> = { ...doc.legend };
  delete legendRest['markers'];
  const legend = {
    ...legendRest,
    ...(working.markers.size > 0 ? { markers: Object.fromEntries(working.markers) } : {}),
  };
  return {
    ...rest,
    formatVersion: working.formatVersion,
    ...(working.tags.size > 0 ? { tags: Object.fromEntries(working.tags) } : {}),
    ...(Object.keys(legend).length > 0 ? { legend } : {}),
    ...(working.fields.size > 0 ? { fields: Object.fromEntries(working.fields) } : {}),
  } as MaporaDocument;
}

function childrenOf(working: Working, parent: TopicId): Topic[] {
  const children: Topic[] = [];
  for (const topic of working.topics.values()) {
    if (topic.parent === parent) children.push(topic);
  }
  return children.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
}

/** Rewrite a sibling run into dense positional order keys. */
function renumber(working: Working, ordered: readonly Topic[]): void {
  ordered.forEach((child, position) => {
    working.topics.set(child.id, { ...child, order: orderKeyAt(position) });
  });
}

function stamp(topic: Topic, ctx: OpContext): Topic {
  const previous = topic.provenance;
  const provenance: Provenance = {
    createdBy: previous?.createdBy ?? ctx.author ?? ctx.actor,
    createdAt: previous?.createdAt ?? ctx.at,
    changedBy: ctx.actor,
    changedAt: ctx.at,
    ...(ctx.session !== undefined ? { session: ctx.session } : {}),
  };
  return { ...topic, provenance };
}

function born(ctx: OpContext): Provenance {
  return {
    createdBy: ctx.author ?? ctx.actor,
    createdAt: ctx.at,
    changedBy: ctx.actor,
    changedAt: ctx.at,
    ...(ctx.session !== undefined ? { session: ctx.session } : {}),
  };
}

function ancestorsOf(working: Working, id: TopicId): TopicId[] {
  const path: TopicId[] = [];
  let cursor = working.topics.get(id)?.parent ?? null;
  let guard = 0;
  while (cursor !== null && guard++ < 10_000) {
    path.push(cursor);
    cursor = working.topics.get(cursor)?.parent ?? null;
  }
  return path;
}

function isDescendant(working: Working, maybeDescendant: TopicId, of: TopicId): boolean {
  return ancestorsOf(working, maybeDescendant).includes(of);
}

function subtreeIds(working: Working, root: TopicId): TopicId[] {
  const out: TopicId[] = [];
  const stack = [root];
  let guard = 0;
  while (stack.length > 0 && guard++ < 1_000_000) {
    const id = stack.pop()!;
    out.push(id);
    for (const child of working.topics.values()) {
      if (child.parent === id) stack.push(child.id);
    }
  }
  return out;
}

/**
 * The only fields a patch may touch.
 *
 * An allowlist rather than "whatever keys the patch has", because TypeScript
 * does not survive the wire: a payload carrying `provenance` would otherwise be
 * copied onto the topic, and `stamp` preserves `createdBy` from what it finds
 * there - so an agent could forge authorship. ADR-0012 rule 5 says provenance
 * comes from the caller's identity and never from the payload, and this is what
 * makes that true at runtime rather than only in the types.
 *
 * `id`, `parent` and `order` are absent deliberately too: identity and
 * structure change through createTopic and moveTopic, which maintain the
 * invariants, not through a field patch that does not.
 */
const PATCHABLE_TOPIC_KEYS = [
  'text',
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
] as const satisfies readonly (keyof TopicPatch)[];

/** A patch that gives a topic a picture or attachments - a 0.5.0 document from then on. */
function carriesFiles(patch: TopicPatch | undefined): boolean {
  return (
    patch?.image !== undefined ||
    (patch?.attachments !== undefined && patch.attachments.length > 0)
  );
}

/** A change that gives a topic sources, or takes them off - 0.9.0's, waiting or not. */
function proposesSources(change: ProposedChange): boolean {
  const inTopic = (topic: ProposedTopic): boolean =>
    topic.sources !== undefined || (topic.children ?? []).some(inTopic);
  if (change.kind === 'add') return inTopic(change.topic);
  return change.kind === 'update' && change.sources !== undefined;
}

/** A change that puts a link on a topic, or takes one off - 0.11.0's, waiting or recorded. */
function carriesLink(change: ProposedChange): boolean {
  const inTopic = (topic: ProposedTopic): boolean =>
    topic.link !== undefined || (topic.children ?? []).some(inTopic);
  if (change.kind === 'add') return inTopic(change.topic);
  return change.kind === 'update' && change.link !== undefined;
}

const PATCHABLE_RELATION_KEYS = [
  'from',
  'to',
  'label',
  'style',
  'ext',
] as const satisfies readonly (keyof RelationPatch)[];

/** Only the patchable keys the patch mentions, taken from the current topic. */
function invertTopicPatch(topic: Topic, patch: TopicPatch): TopicPatch {
  const prior: Record<string, unknown> = {};
  for (const key of PATCHABLE_TOPIC_KEYS) {
    if (!(key in patch)) continue;
    prior[key] = topic[key];
  }
  return prior as TopicPatch;
}

function applyTopicPatch(topic: Topic, patch: TopicPatch): Topic {
  const next: Record<string, unknown> = { ...topic };
  for (const key of PATCHABLE_TOPIC_KEYS) {
    if (!(key in patch)) continue;
    const value = patch[key];
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next as unknown as Topic;
}

/** Place `topic` under `parent` at `index`, renumbering the siblings. */
function insertAt(working: Working, topic: Topic, parent: TopicId, index: number): void {
  const siblings = childrenOf(working, parent).filter((s) => s.id !== topic.id);
  const clamped = Math.max(0, Math.min(Math.trunc(index), siblings.length));
  const ordered = [...siblings];
  ordered.splice(clamped, 0, { ...topic, parent });
  working.topics.set(topic.id, { ...topic, parent });
  renumber(working, ordered);
}

function resolveParent(
  working: Working,
  wanted: TopicId,
  path: readonly TopicId[] | undefined,
  what: string,
): TopicId | undefined {
  if (working.topics.has(wanted)) return wanted;
  for (const candidate of path ?? []) {
    if (working.topics.has(candidate)) {
      working.adjustments.push({
        kind: 'reparented',
        detail: `${what}: parent ${wanted} no longer exists, so it was placed under ${candidate} instead`,
      });
      return candidate;
    }
  }
  if (working.topics.has(working.root)) {
    working.adjustments.push({
      kind: 'reparented',
      detail: `${what}: parent ${wanted} and all its ancestors are gone, so it was placed at the root`,
    });
    return working.root;
  }
  return undefined;
}

function step(
  working: Working,
  operation: Operation,
  ctx: OpContext,
): Operation[] | OpError {
  switch (operation.op) {
    case 'createTopic': {
      if (working.topics.has(operation.id)) {
        return {
          code: 'duplicate-id',
          message: `topic ${operation.id} already exists`,
          operation,
        };
      }
      if (!working.topics.has(operation.parent)) {
        return {
          code: 'unknown-topic',
          message: `no parent ${operation.parent}`,
          operation,
        };
      }
      const topic: Topic = {
        id: operation.id,
        parent: operation.parent,
        order: orderKeyAt(0),
        text: operation.patch?.text ?? [{ t: '' }],
        type: operation.patch?.type ?? 'topic',
        provenance: born(ctx),
      };
      const withPatch = applyTopicPatch(topic, operation.patch ?? {});
      insertAt(working, withPatch, operation.parent, operation.index);
      stampTicks(working, operation.patch?.fields);
      if (operation.patch?.link !== undefined) raiseVersion(working, LINKS_VERSION);
      if (carriesFiles(operation.patch)) raiseVersion(working, FILES_VERSION);
      if (operation.patch?.sources !== undefined) raiseVersion(working, SOURCES_VERSION);
      return [{ op: 'deleteSubtree', id: operation.id }];
    }

    case 'deleteSubtree': {
      if (operation.id === working.root) {
        return {
          code: 'root-immutable',
          message: 'the root topic cannot be deleted',
          operation,
        };
      }
      const target = working.topics.get(operation.id);
      if (target === undefined) {
        return { code: 'unknown-topic', message: `no topic ${operation.id}`, operation };
      }

      const removedIds = new Set(subtreeIds(working, operation.id));
      const removedTopics = [...removedIds].map((id) => working.topics.get(id)!);
      const parentPath = ancestorsOf(working, operation.id);
      const index = childrenOf(working, target.parent!).findIndex(
        (c) => c.id === operation.id,
      );

      // Relations touching the subtree go too, or invariant 3 breaks.
      const removedRelations: Relation[] = [];
      for (const relation of working.relations.values()) {
        if (removedIds.has(relation.from) || removedIds.has(relation.to)) {
          removedRelations.push(relation);
          working.relations.delete(relation.id);
        }
      }

      // So do blockedBy references held by survivors.
      const strippedBlockedBy: { id: TopicId; ids: readonly TopicId[] }[] = [];
      for (const topic of working.topics.values()) {
        if (removedIds.has(topic.id)) continue;
        const blockers = topic.task?.blockedBy;
        if (blockers === undefined || blockers.length === 0) continue;
        const kept = blockers.filter((b) => !removedIds.has(b));
        if (kept.length === blockers.length) continue;
        strippedBlockedBy.push({ id: topic.id, ids: blockers });
        working.topics.set(
          topic.id,
          stamp({ ...topic, task: { ...topic.task, blockedBy: kept } }, ctx),
        );
      }

      for (const id of removedIds) working.topics.delete(id);
      renumber(working, childrenOf(working, target.parent!));

      return [
        {
          op: 'restoreSubtree',
          topics: removedTopics,
          relations: removedRelations,
          blockedBy: strippedBlockedBy,
          parentPath,
          index: index < 0 ? 0 : index,
        },
      ];
    }

    case 'restoreSubtree': {
      const [subtreeRoot] = operation.topics.filter(
        (t) => !operation.topics.some((other) => other.id === t.parent),
      );
      if (subtreeRoot === undefined) {
        return {
          code: 'unknown-topic',
          message: 'restore has no subtree root',
          operation,
        };
      }
      const parent = resolveParent(
        working,
        subtreeRoot.parent ?? working.root,
        operation.parentPath,
        `restoring ${subtreeRoot.id}`,
      );
      if (parent === undefined) {
        return { code: 'unknown-topic', message: 'nowhere to restore to', operation };
      }

      for (const topic of operation.topics) {
        if (working.topics.has(topic.id)) {
          return {
            code: 'duplicate-id',
            message: `topic ${topic.id} already exists`,
            operation,
          };
        }
        working.topics.set(topic.id, topic);
      }
      insertAt(working, { ...subtreeRoot, parent }, parent, operation.index);

      for (const relation of operation.relations) {
        if (!working.topics.has(relation.from) || !working.topics.has(relation.to)) {
          working.adjustments.push({
            kind: 'relation-dropped',
            detail: `relation ${relation.id} was not restored: an endpoint no longer exists`,
          });
          continue;
        }
        working.relations.set(relation.id, relation);
      }

      for (const entry of operation.blockedBy) {
        const topic = working.topics.get(entry.id);
        if (topic === undefined) continue;
        const kept = entry.ids.filter((b) => working.topics.has(b));
        if (kept.length !== entry.ids.length) {
          working.adjustments.push({
            kind: 'blocked-by-dropped',
            detail: `some blockers of ${entry.id} no longer exist and were not restored`,
          });
        }
        working.topics.set(topic.id, {
          ...topic,
          task: { ...topic.task, blockedBy: kept },
        });
      }

      return [{ op: 'deleteSubtree', id: subtreeRoot.id }];
    }

    case 'moveTopic': {
      if (operation.id === working.root) {
        return {
          code: 'root-immutable',
          message: 'the root topic cannot be moved',
          operation,
        };
      }
      const topic = working.topics.get(operation.id);
      if (topic === undefined) {
        return { code: 'unknown-topic', message: `no topic ${operation.id}`, operation };
      }
      const parent = resolveParent(
        working,
        operation.parent,
        operation.parentPath,
        `moving ${operation.id}`,
      );
      if (parent === undefined) {
        return {
          code: 'unknown-topic',
          message: `no parent ${operation.parent}`,
          operation,
        };
      }
      if (parent === operation.id || isDescendant(working, parent, operation.id)) {
        return {
          code: 'cycle',
          message: `moving ${operation.id} under ${parent} would make it its own ancestor`,
          operation,
        };
      }

      const oldParent = topic.parent!;
      const oldIndex = childrenOf(working, oldParent).findIndex(
        (c) => c.id === operation.id,
      );
      const oldPath = ancestorsOf(working, operation.id);

      working.topics.set(operation.id, stamp(topic, ctx));
      insertAt(working, working.topics.get(operation.id)!, parent, operation.index);
      if (oldParent !== parent) renumber(working, childrenOf(working, oldParent));

      return [
        {
          op: 'moveTopic',
          id: operation.id,
          parent: oldParent,
          index: oldIndex < 0 ? 0 : oldIndex,
          parentPath: oldPath,
        },
      ];
    }

    case 'patchTopic': {
      const topic = working.topics.get(operation.id);
      if (topic === undefined) {
        return { code: 'unknown-topic', message: `no topic ${operation.id}`, operation };
      }
      const prior = invertTopicPatch(topic, operation.patch);
      working.topics.set(
        operation.id,
        stamp(applyTopicPatch(topic, operation.patch), ctx),
      );
      stampTicks(working, operation.patch.fields);
      if (operation.patch.link !== undefined) raiseVersion(working, LINKS_VERSION);
      if (carriesFiles(operation.patch)) raiseVersion(working, FILES_VERSION);
      if (operation.patch?.sources !== undefined) raiseVersion(working, SOURCES_VERSION);
      return [{ op: 'patchTopic', id: operation.id, patch: prior }];
    }

    case 'addRelation': {
      const { relation } = operation;
      if (working.relations.has(relation.id)) {
        return {
          code: 'duplicate-id',
          message: `relation ${relation.id} exists`,
          operation,
        };
      }
      for (const end of [relation.from, relation.to]) {
        if (!working.topics.has(end)) {
          return {
            code: 'unknown-topic',
            message: `relation endpoint ${end} missing`,
            operation,
          };
        }
      }
      working.relations.set(relation.id, { ...relation, provenance: born(ctx) });
      return [{ op: 'removeRelation', id: relation.id }];
    }

    case 'removeRelation': {
      const relation = working.relations.get(operation.id);
      if (relation === undefined) {
        return {
          code: 'unknown-relation',
          message: `no relation ${operation.id}`,
          operation,
        };
      }
      working.relations.delete(operation.id);
      return [{ op: 'addRelation', relation }];
    }

    case 'patchRelation': {
      const relation = working.relations.get(operation.id);
      if (relation === undefined) {
        return {
          code: 'unknown-relation',
          message: `no relation ${operation.id}`,
          operation,
        };
      }
      const prior: Record<string, unknown> = {};
      const next: Record<string, unknown> = { ...relation };
      for (const key of PATCHABLE_RELATION_KEYS) {
        if (!(key in operation.patch)) continue;
        prior[key] = relation[key];
        const value = operation.patch[key];
        if (value === undefined) delete next[key];
        else next[key] = value;
      }
      working.relations.set(operation.id, next as unknown as Relation);
      return [{ op: 'patchRelation', id: operation.id, patch: prior as RelationPatch }];
    }

    case 'defineTag': {
      if (operation.tag === undefined) {
        for (const topic of working.topics.values()) {
          if (topic.tags?.includes(operation.id) === true) {
            return {
              code: 'invariant',
              message: `tag ${operation.id} is still on topic ${topic.id}; remove it there first`,
              operation,
            };
          }
        }
      }
      const previous = working.tags.get(operation.id);
      if (operation.tag === undefined) working.tags.delete(operation.id);
      else working.tags.set(operation.id, operation.tag);
      working.definitionsChanged = true;
      return [{ op: 'defineTag', id: operation.id, tag: previous }];
    }

    case 'defineMarker': {
      // Refused here rather than left to the reference invariant, which checks
      // markers only while the legend has some: removing the LAST one drops
      // the legend's markers entirely, the check is skipped, and a topic is
      // left pointing at nothing.
      if (operation.marker === undefined) {
        for (const topic of working.topics.values()) {
          if (topic.markers?.includes(operation.id) === true) {
            return {
              code: 'invariant',
              message: `marker ${operation.id} is still on topic ${topic.id}; remove it there first`,
              operation,
            };
          }
        }
      }
      const previous = working.markers.get(operation.id);
      if (operation.marker === undefined) working.markers.delete(operation.id);
      else working.markers.set(operation.id, operation.marker);
      working.definitionsChanged = true;
      return [{ op: 'defineMarker', id: operation.id, marker: previous }];
    }

    case 'defineField': {
      const previous = working.fields.get(operation.id);
      // Refused while a topic carries it - removed, its values would point at
      // nothing; made another kind, they would be the wrong kind. A new label
      // for the same kind is fine.
      if (operation.field === undefined || operation.field.kind !== previous?.kind) {
        for (const topic of working.topics.values()) {
          if (topic.fields?.[operation.id] === undefined) continue;
          return {
            code: 'invariant',
            message:
              operation.field === undefined
                ? `field ${operation.id} is still on topic ${topic.id}; remove it there first`
                : `field ${operation.id} is a ${previous?.kind ?? 'field'} on topic ${topic.id}; it cannot become a ${operation.field.kind}`,
            operation,
          };
        }
      }
      if (operation.field === undefined) working.fields.delete(operation.id);
      else working.fields.set(operation.id, operation.field);
      if (operation.field !== undefined) {
        raiseVersion(working, FIELDS_VERSION);
        // A goal of times a period is 0.3.0's; 0.2.0's perWeek is not.
        if ('times' in operation.field || 'per' in operation.field) {
          raiseVersion(working, HABIT_GOALS_VERSION);
        }
        if (operation.field.kind === 'time') raiseVersion(working, TIME_VERSION);
      }
      working.definitionsChanged = true;
      return [{ op: 'defineField', id: operation.id, field: previous }];
    }

    case 'propose': {
      const refuse = (message: string): OpError => ({
        code: 'proposal',
        message,
        operation,
      });
      if (working.proposals.has(operation.id))
        return refuse(`proposal ${operation.id} exists`);
      if (operation.changes.length === 0)
        return refuse('a proposal must ask for something');
      if (operation.changes.length > MAX_PROPOSED_TOPICS) {
        return refuse(`a proposal may have at most ${MAX_PROPOSED_TOPICS} parts`);
      }
      for (const change of operation.changes) {
        const problem = changeProblem(change);
        if (problem !== undefined) return refuse(problem);
      }
      const undo: Operation[] = [
        { op: 'setProposal', id: operation.id, proposal: undefined },
      ];
      // The proposer's settled long ago go: kept a while so it can see how
      // they went, not for ever.
      for (const [id, proposal] of working.proposals) {
        if (proposal.by !== ctx.actor || !settledLongAgo(proposal, ctx.at)) continue;
        working.proposals.delete(id);
        undo.push({ op: 'setProposal', id: id as ProposalId, proposal });
      }
      working.proposals.set(operation.id, {
        by: ctx.actor,
        at: ctx.at,
        ...(ctx.session !== undefined ? { session: ctx.session } : {}),
        parts: operation.changes.map((change) => ({ change })),
      });
      working.proposalsChanged = true;
      raiseVersion(working, PROPOSALS_VERSION);
      if (operation.changes.some(proposesSources)) raiseVersion(working, SOURCES_VERSION);
      if (operation.changes.some(carriesLink))
        raiseVersion(working, PROPOSED_LINKS_VERSION);
      return undo;
    }

    case 'settle': {
      const refuse = (message: string): OpError => ({
        code: 'proposal',
        message,
        operation,
      });
      const proposal = working.proposals.get(operation.id);
      if (proposal === undefined) return refuse(`no proposal ${operation.id}`);
      const parts = [...new Set(operation.parts)].sort((a, b) => a - b);
      if (parts.length === 0 || parts.length !== operation.parts.length) {
        return refuse('name each part to settle once');
      }
      for (const i of parts) {
        const part = Number.isInteger(i) ? proposal.parts[i] : undefined;
        if (part === undefined)
          return refuse(`proposal ${operation.id} has no part ${i}`);
        if (part.outcome !== undefined)
          return refuse(`part ${i + 1} was already ${part.outcome}`);
      }
      if (operation.outcome === 'withdrawn') {
        if (ctx.actor !== proposal.by)
          return refuse('only the agent that proposed it can withdraw it');
      } else if (ctx.actor === proposal.by || !isPerson(ctx.actor)) {
        // An agent never settles its own proposal, nor any other.
        return refuse('only a person can accept or reject a proposal');
      }

      const undo: Operation[] = [];
      if (operation.outcome === 'accepted') {
        // Made by the person, written by the agent.
        const as: OpContext = { ...ctx, author: proposal.by };
        for (const i of parts) {
          const planned = planChange(
            {
              root: working.root,
              topics: [...working.topics.values()],
              relations: [...working.relations.values()],
            },
            proposal.parts[i]!.change,
          );
          if ('refused' in planned) {
            return refuse(`part ${i + 1} cannot be accepted now: ${planned.refused}`);
          }
          for (const made of planned.operations) {
            const outcome = step(working, made, as);
            if (!Array.isArray(outcome)) return outcome;
            undo.unshift(...outcome);
          }
        }
      }
      working.proposals.set(operation.id, {
        ...proposal,
        parts: proposal.parts.map((part, i) =>
          parts.includes(i)
            ? {
                ...part,
                outcome: operation.outcome,
                settledBy: ctx.actor,
                settledAt: ctx.at,
              }
            : part,
        ),
      });
      working.proposalsChanged = true;
      return [...undo, { op: 'setProposal', id: operation.id, proposal }];
    }

    case 'write': {
      const refuse = (message: string): OpError => ({
        code: 'proposal',
        message,
        operation,
      });
      if (working.written.has(operation.id) || working.proposals.has(operation.id))
        return refuse(`${operation.id} exists`);
      if (operation.changes.length === 0) return refuse('a write must change something');
      if (operation.changes.length > MAX_PROPOSED_TOPICS) {
        return refuse(`a write may have at most ${MAX_PROPOSED_TOPICS} parts`);
      }
      const undo: Operation[] = [];
      const parts: WrittenPart[] = [];
      for (const change of operation.changes) {
        const planned = planChange(
          {
            root: working.root,
            topics: [...working.topics.values()],
            relations: [...working.relations.values()],
          },
          change,
        );
        if ('refused' in planned) return refuse(planned.refused);
        const back: Operation[] = [];
        for (const made of planned.operations) {
          const outcome = step(working, made, ctx);
          if (!Array.isArray(outcome)) return outcome;
          back.unshift(...outcome);
        }
        undo.unshift(...back);
        const before = beforeFrom(change, back);
        parts.push({ change, ...(before !== undefined ? { before } : {}) });
      }
      const forget = (id: string) => {
        undo.push({
          op: 'setWritten',
          id: id as ProposalId,
          written: working.written.get(id),
        });
        working.written.delete(id);
      };
      // Settled long ago, its agent has seen how it went.
      for (const [id, write] of [...working.written])
        if (settledLongAgo(write, ctx.at)) forget(id);
      const oldest = [...working.written].sort(([a, p], [b, q]) =>
        p.at < q.at ? -1 : p.at > q.at ? 1 : a < b ? -1 : 1,
      );
      for (const [id] of oldest.slice(
        0,
        Math.max(0, working.written.size + 1 - MAX_WRITTEN),
      ))
        forget(id);
      working.written.set(operation.id, {
        by: ctx.actor,
        at: ctx.at,
        ...(ctx.session !== undefined ? { session: ctx.session } : {}),
        parts,
      });
      undo.push({ op: 'setWritten', id: operation.id, written: undefined });
      working.writtenChanged = true;
      raiseVersion(working, WRITTEN_VERSION);
      if (operation.changes.some(carriesLink))
        raiseVersion(working, PROPOSED_LINKS_VERSION);
      return undo;
    }

    case 'review': {
      const refuse = (message: string): OpError => ({
        code: 'proposal',
        message,
        operation,
      });
      const { outcome } = operation;
      if (outcome !== 'kept' && outcome !== 'undone')
        return refuse(`unknown outcome ${String(outcome)}`);
      if (operation.refs.length === 0) return refuse('name what to settle');
      let waiting: { id: ProposalId; part: number }[] = [];
      const undo: Operation[] = [];
      for (const { id, parts } of operation.refs) {
        const write = working.written.get(id);
        if (write === undefined) return refuse(`no direct change ${id}`);
        const own = ctx.actor === write.by;
        if (
          outcome === 'kept' ? own || !isPerson(ctx.actor) : !own && !isPerson(ctx.actor)
        ) {
          return refuse(
            outcome === 'kept'
              ? 'only a person can keep a direct change'
              : 'only a person, or the agent that made it, can undo a direct change',
          );
        }
        if (parts.length === 0 || new Set(parts).size !== parts.length)
          return refuse('name each part to settle once');
        for (const part of parts) {
          const one = Number.isInteger(part) ? write.parts[part] : undefined;
          if (one === undefined) return refuse(`direct change ${id} has no part ${part}`);
          if (one.outcome !== undefined)
            return refuse(`part ${part + 1} was already ${one.outcome}`);
          if (waiting.some((w) => w.id === id && w.part === part))
            return refuse('name each part to settle once');
          waiting.push({ id, part });
        }
        undo.push({ op: 'setWritten', id, written: write });
      }

      let settled: { id: ProposalId; part: number }[] = [];
      if (outcome === 'kept') settled = waiting;
      else {
        // Newest first, and round again while that frees another: a change
        // built on by a later one can go once the later one has.
        waiting = [...waiting].reverse();
        let why = '';
        for (let last = -1; waiting.length > 0 && settled.length !== last;) {
          last = settled.length;
          const left: typeof waiting = [];
          for (const ref of waiting) {
            const planned = planUndo(
              working,
              working.written.get(ref.id)!.parts[ref.part]!,
            );
            if ('refused' in planned) {
              why = planned.refused;
              left.push(ref);
              continue;
            }
            for (const made of planned.operations) {
              const result = step(working, made, ctx);
              if (!Array.isArray(result)) return result;
              undo.unshift(...result);
            }
            settled.push(ref);
          }
          waiting = left;
        }
        if (
          waiting.length > 0 &&
          (operation.whatCanBe !== true || settled.length === 0)
        ) {
          return refuse(`cannot be undone: ${why}`);
        }
      }

      for (const { id } of operation.refs) {
        const write = working.written.get(id)!;
        const parts = write.parts.map((part, i): WrittenPart =>
          settled.some((s) => s.id === id && s.part === i)
            ? { change: part.change, outcome, settledBy: ctx.actor, settledAt: ctx.at }
            : part,
        );
        // All of it kept: nothing left to tell anyone.
        if (parts.every((part) => part.outcome === 'kept')) working.written.delete(id);
        else working.written.set(id, { ...write, parts });
      }
      working.writtenChanged = true;
      return undo;
    }

    case 'setWritten': {
      const previous = working.written.get(operation.id);
      if (operation.written === undefined) working.written.delete(operation.id);
      else {
        working.written.set(operation.id, operation.written);
        raiseVersion(working, WRITTEN_VERSION);
        if (operation.written.parts.some((part) => carriesLink(part.change)))
          raiseVersion(working, PROPOSED_LINKS_VERSION);
      }
      working.writtenChanged = true;
      return [{ op: 'setWritten', id: operation.id, written: previous }];
    }

    case 'defineView': {
      const problem =
        operation.view === undefined ? undefined : viewProblem(operation.view);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(operation.id)) {
        return {
          code: 'invariant',
          message: `view id ${JSON.stringify(operation.id)} is not lowercase letters, digits and dashes`,
          operation,
        };
      }
      if (problem !== undefined)
        return { code: 'invariant', message: problem, operation };
      const previous = working.views.get(operation.id);
      if (operation.view === undefined) working.views.delete(operation.id);
      else {
        working.views.set(operation.id, operation.view);
        raiseVersion(working, VIEWS_VERSION);
        if (operation.view.filter.time !== undefined) raiseVersion(working, TIME_VERSION);
      }
      working.viewsChanged = true;
      return [{ op: 'defineView', id: operation.id, view: previous }];
    }

    case 'setProposal': {
      const previous = working.proposals.get(operation.id);
      if (operation.proposal === undefined) working.proposals.delete(operation.id);
      else {
        working.proposals.set(operation.id, operation.proposal);
        raiseVersion(working, PROPOSALS_VERSION);
        if (operation.proposal.parts.some((part) => proposesSources(part.change))) {
          raiseVersion(working, SOURCES_VERSION);
        }
        if (operation.proposal.parts.some((part) => carriesLink(part.change)))
          raiseVersion(working, PROPOSED_LINKS_VERSION);
      }
      working.proposalsChanged = true;
      return [{ op: 'setProposal', id: operation.id, proposal: previous }];
    }
  }
}

/** Why `view` is not one the format can hold - or undefined when it is. */
function viewProblem(view: SavedView): string | undefined {
  if (
    typeof view.name !== 'string' ||
    view.name.trim() === '' ||
    view.name.length > 100
  ) {
    return 'a view needs a name of at most 100 characters';
  }
  const f = view.filter as Record<string, unknown> | undefined;
  if (typeof f !== 'object' || f === null) return 'a view needs a filter';
  const known = [
    'tags',
    'markers',
    'types',
    'priorities',
    'progress',
    'due',
    'time',
    'withSubtopics',
  ];
  const extra = Object.keys(f).find((k) => !known.includes(k));
  if (extra !== undefined) return `a filter cannot carry ${extra}`;
  for (const key of ['tags', 'markers', 'types', 'priorities']) {
    if (f[key] !== undefined && !Array.isArray(f[key]))
      return `a filter's ${key} must be a list`;
  }
  if (f['progress'] !== undefined && f['progress'] !== 'open' && f['progress'] !== 'done')
    return 'progress is open or done';
  if (f['due'] !== undefined && f['due'] !== 'overdue' && f['due'] !== 'week')
    return 'due is overdue or week';
  if (f['time'] !== undefined && f['time'] !== 'behind' && f['time'] !== 'running')
    return 'time is behind or running';
  return undefined;
}

/** `a` < `b`, comparing dotted version numbers part by part. */
/** Stamp the document `version` if it says less - never lower it. */
function raiseVersion(working: Working, version: string): void {
  if (olderThan(working.formatVersion, version)) working.formatVersion = version;
}

/** A day ticked more than once is 0.3.0's: a 0.2.0 reader takes each day once. */
function stampTicks(
  working: Working,
  fields: Readonly<Record<string, FieldValue>> | undefined,
): void {
  for (const value of Object.values(fields ?? {})) {
    if ('done' in value && new Set(value.done).size < value.done.length) {
      raiseVersion(working, HABIT_GOALS_VERSION);
      return;
    }
  }
}

function olderThan(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

/**
 * Apply operations atomically.
 *
 * The inverse operations come back in the order needed to undo them - reversed
 * relative to application - so `apply(doc, result.inverse, ctx)` restores the
 * previous document, provenance aside. Provenance is deliberately NOT restored:
 * an undo is a real change by a real actor, and docs/04 requires it to be a new
 * forward operation rather than a rewind of shared history.
 */
export function apply(
  doc: MaporaDocument,
  operations: readonly Operation[],
  ctx: OpContext,
  options: ApplyOptions = {},
): ApplyResult {
  const working = load(doc);
  const inverse: Operation[] = [];

  for (const operation of operations) {
    const outcome = step(working, operation, ctx);
    if (!Array.isArray(outcome)) {
      // Atomic: the caller's document is untouched, because `working` is a copy.
      return { ok: false, error: outcome };
    }
    inverse.unshift(...outcome);
  }

  const next = unload(doc, working);

  if (options.validate !== false) {
    const violations = findViolations(next);
    if (violations.length > 0) {
      return {
        ok: false,
        error: {
          code: 'invariant',
          message: `the result would violate ${violations.length} invariant(s)`,
          violations,
        },
      };
    }
  }

  return { ok: true, document: next, inverse, adjustments: working.adjustments };
}
