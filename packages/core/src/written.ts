/**
 * What agents changed directly, and undoing it one change at a time.
 * See ADR-0036.
 *
 * Where a person lets agents change a map directly, each write is recorded
 * in the map with what it replaced, until the person has looked at it. An
 * undo is a new edit, made against the map as it is by then, and it only
 * takes back what is still as the agent left it. What anyone did since stays:
 *
 * - an updated topic gets back each thing nobody has changed again;
 * - an added one goes, unless something was added to it or under it since;
 * - a moved one goes back, unless it was moved again;
 * - a deleted branch comes back whole, to the nearest topic still there.
 *
 * The record comes with the map, and a map may come from anyone. So nothing
 * in it is taken for granted: what an undo does is worked out here from the
 * kind of change, and can only ever be the reverse of what is shown.
 *
 * Pure.
 */
import type {
  MaporaDocument,
  ProposedChange,
  ProposedTopic,
  RichText,
  Relation,
  TaskFields,
  Topic,
  TopicId,
  TopicLink,
  TopicSource,
  Written,
  WrittenBefore,
  WrittenPart,
} from '@mapora/schema';
import type { Operation, TopicPatch } from './operation-types.ts';
import { TYPES, changeProblem, createdBy, type PartRef } from './proposals.ts';
import { linkKind } from './links.ts';
import { sourcesProblem } from './sources.ts';

/** Most writes a map remembers. Beyond it the oldest go, looked at or not. */
export const MAX_WRITTEN = 200;

/** What planning an undo needs of a map. */
export interface UndoView {
  readonly root: TopicId;
  readonly topics: ReadonlyMap<TopicId, Topic>;
  readonly relations: ReadonlyMap<string, Relation>;
  readonly tags: ReadonlyMap<string, unknown>;
  readonly markers: ReadonlyMap<string, unknown>;
  readonly fields: ReadonlyMap<string, unknown>;
}

export function undoViewOf(doc: MaporaDocument): UndoView {
  return {
    root: doc.root,
    topics: new Map(doc.topics.map((t) => [t.id, t])),
    relations: new Map((doc.relations ?? []).map((r) => [r.id, r])),
    tags: new Map(Object.entries(doc.tags ?? {})),
    markers: new Map(Object.entries(doc.legend?.markers ?? {})),
    fields: new Map(Object.entries(doc.fields ?? {})),
  };
}

/** What `change` replaced, read from the edits that would reverse it. */
export function beforeFrom(
  change: ProposedChange,
  inverse: readonly Operation[],
): WrittenBefore | undefined {
  switch (change.kind) {
    case 'update': {
      const back = inverse.find((op) => op.op === 'patchTopic' && op.id === change.id);
      if (back?.op !== 'patchTopic') return undefined;
      const was: Record<string, unknown> = {};
      for (const key of ['text', 'type', 'note', 'task', 'sources', 'link'] as const) {
        if (key in change) was[key] = back.patch[key] ?? null;
      }
      return was as WrittenBefore;
    }
    case 'move': {
      const back = inverse.find((op) => op.op === 'moveTopic' && op.id === change.id);
      if (back?.op !== 'moveTopic') return undefined;
      return { parent: back.parent, index: back.index };
    }
    case 'delete': {
      const back = inverse.find((op) => op.op === 'restoreSubtree');
      if (back?.op !== 'restoreSubtree') return undefined;
      const { topics, relations, blockedBy, parentPath, index } = back;
      return {
        index,
        parentPath,
        topics,
        ...(relations.length > 0 ? { relations } : {}),
        ...(blockedBy.length > 0 ? { blockedBy } : {}),
      };
    }
    case 'add':
    case 'link':
      return undefined;
  }
}

export type PlannedUndo =
  | {
      readonly operations: readonly Operation[];
      /** What stays because it was changed again since: `name`, `note`, `due`. */
      readonly stays: readonly string[];
    }
  | { readonly refused: string };

/** The same value, whatever order its members are in: merging does not keep that. */
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null)
    return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = (o: object) =>
    Object.keys(o).filter((k) => (o as Record<string, unknown>)[k] !== undefined);
  const ka = keys(a);
  return (
    ka.length === keys(b).length &&
    ka.every((k) =>
      equal((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  );
}

const isList = (v: unknown): v is readonly unknown[] => Array.isArray(v);
const isRuns = (v: unknown): v is RichText =>
  isList(v) &&
  v.every(
    (run) =>
      typeof run === 'object' &&
      run !== null &&
      typeof (run as { t?: unknown }).t === 'string',
  );
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !isList(v);

const SINCE = 'it has been changed again since';

/** The edits that take `part` back, on the map as it is - or why it cannot be. */
export function planUndo(view: UndoView, part: WrittenPart): PlannedUndo {
  const { change } = part;
  if (changeProblem(change) !== undefined)
    return { refused: 'the record of it does not make sense' };
  const before: Readonly<Record<string, unknown>> = isRecord(part.before)
    ? part.before
    : {};
  switch (change.kind) {
    case 'add':
      return undoAdd(view, change);
    case 'update':
      return undoUpdate(view, change, before);
    case 'move': {
      const topic = view.topics.get(change.id);
      if (topic === undefined) return { refused: 'the topic is not in the map any more' };
      if (topic.parent !== change.parent)
        return { refused: 'it has been moved again since' };
      const parent = before['parent'] as TopicId;
      if (!view.topics.has(parent)) return { refused: 'the topic it was under is gone' };
      for (
        let at: TopicId | null = parent, n = 0;
        at !== null && n <= view.topics.size;
        n++
      ) {
        if (at === change.id)
          return { refused: 'the topic it was under is now under it' };
        at = view.topics.get(at)?.parent ?? null;
      }
      return {
        operations: [
          { op: 'moveTopic', id: change.id, parent, index: place(before['index']) },
        ],
        stays: [],
      };
    }
    case 'delete':
      return undoDelete(view, change.id, before);
    case 'link': {
      const relation = view.relations.get(change.id);
      if (relation === undefined)
        return { refused: 'the link is not in the map any more' };
      if (
        relation.from !== change.from ||
        relation.to !== change.to ||
        relation.label !== change.label.trim()
      ) {
        return { refused: SINCE };
      }
      return { operations: [{ op: 'removeRelation', id: relation.id }], stays: [] };
    }
  }
}

const place = (index: unknown) =>
  Number.isInteger(index) && (index as number) >= 0 ? (index as number) : 0;

function undoAdd(
  view: UndoView,
  change: Extract<ProposedChange, { kind: 'add' }>,
): PlannedUndo {
  const made = new Map<TopicId, ProposedTopic>();
  const walk = (topic: ProposedTopic) => {
    made.set(topic.id, topic);
    topic.children?.forEach(walk);
  };
  walk(change.topic);
  const left = [...made.keys()].filter((id) => view.topics.has(id));
  if (left.length === 0) return { refused: 'it is not in the map any more' };
  for (const id of left) {
    if (id === view.root) return { refused: 'the central topic cannot be deleted' };
    if (!asAdded(view.topics.get(id)!, made.get(id)!)) return { refused: SINCE };
  }
  const gone = new Set(left);
  for (const topic of view.topics.values()) {
    if (gone.has(topic.id)) continue;
    if (topic.parent !== null && gone.has(topic.parent))
      return { refused: 'something was put under it since' };
    if (topic.task?.blockedBy?.some((id) => gone.has(id)) === true)
      return { refused: 'another topic waits for it now' };
  }
  for (const relation of view.relations.values()) {
    if (gone.has(relation.from) || gone.has(relation.to))
      return { refused: 'it has been linked since' };
  }
  return {
    operations: left
      .filter((id) => !gone.has(view.topics.get(id)!.parent!))
      .map((id) => ({ op: 'deleteSubtree', id })),
    stays: [],
  };
}

/** Is `topic` still what the agent added, with nothing put on it since? Folded or not is no change. */
function asAdded(topic: Topic, added: ProposedTopic): boolean {
  const task = { ...added.task };
  return (
    equal(topic.text, [{ t: added.text }]) &&
    topic.type === (added.type ?? (Object.keys(task).length > 0 ? 'task' : 'topic')) &&
    equal(
      topic.note,
      added.note !== undefined && added.note.trim() !== ''
        ? [{ t: added.note }]
        : undefined,
    ) &&
    equal(topic.task ?? {}, task) &&
    equal(topic.sources, added.sources) &&
    equal(topic.link, added.link) &&
    (['tags', 'markers', 'attachments'] as const).every(
      (key) => (topic[key]?.length ?? 0) === 0,
    ) &&
    (['fields', 'style'] as const).every(
      (key) => Object.keys(topic[key] ?? {}).length === 0,
    ) &&
    topic.image === undefined &&
    topic.transclude === undefined
  );
}

/** A link as the format has it - the person's own may well have been an address. */
const isLink = (v: unknown): v is TopicLink =>
  isRecord(v) && typeof v['href'] === 'string' && linkKind(v['href']) !== undefined;

function undoUpdate(
  view: UndoView,
  change: Extract<ProposedChange, { kind: 'update' }>,
  before: Readonly<Record<string, unknown>>,
): PlannedUndo {
  const topic = view.topics.get(change.id);
  if (topic === undefined) return { refused: 'the topic is not in the map any more' };
  const patch: { -readonly [K in keyof TopicPatch]: TopicPatch[K] } = {};
  const stays: string[] = [];
  const broken = { refused: 'the record of what was there before is missing' };

  if (change.text !== undefined) {
    if (!isRuns(before['text'])) return broken;
    if (equal(topic.text, [{ t: change.text }])) patch.text = before['text'];
    else stays.push('name');
  }
  if (change.type !== undefined) {
    if (!(TYPES as readonly unknown[]).includes(before['type'])) return broken;
    if (topic.type === change.type) patch.type = before['type'] as Topic['type'];
    else stays.push('type');
  }
  if (change.note !== undefined) {
    const was = before['note'];
    if (was !== null && !isRuns(was)) return broken;
    if (equal(topic.note, change.note === null ? undefined : [{ t: change.note }]))
      patch.note = was ?? undefined;
    else stays.push('note');
  }
  if (change.sources !== undefined) {
    const was = before['sources'];
    if (was !== null && sourcesProblem(was) !== undefined) return broken;
    if (equal(topic.sources, change.sources ?? undefined))
      patch.sources = (was as readonly TopicSource[] | null) ?? undefined;
    else stays.push('sources');
  }
  if (change.link !== undefined) {
    const was = before['link'];
    if (was !== null && !isLink(was)) return broken;
    if (equal(topic.link, change.link ?? undefined)) patch.link = was ?? undefined;
    else stays.push('link');
  }
  if (change.task !== undefined) {
    const was = before['task'];
    if (was !== null && !isRecord(was)) return broken;
    // One by one: a due date the person moved stays, a priority nobody touched goes back.
    const now: Record<string, unknown> = { ...topic.task };
    let back = false;
    for (const [key, value] of Object.entries(change.task)) {
      if (!equal(now[key], value ?? undefined)) {
        stays.push(key);
        continue;
      }
      back = true;
      if (was?.[key] === undefined) delete now[key];
      else now[key] = was[key];
    }
    if (back) patch.task = Object.keys(now).length > 0 ? (now as TaskFields) : undefined;
  }
  if (Object.keys(patch).length === 0) return { refused: SINCE };
  return { operations: [{ op: 'patchTopic', id: topic.id, patch }], stays };
}

function undoDelete(
  view: UndoView,
  id: TopicId,
  before: Readonly<Record<string, unknown>>,
): PlannedUndo {
  const list = before['topics'];
  const isTopic = (v: unknown): v is Topic =>
    isRecord(v) && typeof v['id'] === 'string' && isRuns(v['text']);
  if (!isList(list) || !list.every(isTopic))
    return { refused: 'the record of what was there before is missing' };
  const topics = list as readonly Topic[];
  const ids = new Set(topics.map((t) => t.id));
  // The branch that was deleted and nothing beside it: one top, and it is the topic named.
  if (
    !ids.has(id) ||
    topics.some((t) => (t.id === id) === (t.parent !== null && ids.has(t.parent)))
  ) {
    return { refused: 'the record of it does not make sense' };
  }
  if (topics.some((t) => view.topics.has(t.id)))
    return { refused: 'it is in the map again already' };

  // A tag, marker or field deleted since cannot come back with it.
  const known = <T extends string>(
    values: readonly T[] | undefined,
    all: ReadonlyMap<string, unknown>,
  ) => {
    const still = (values ?? []).filter((v) => all.has(v));
    return still.length > 0 ? still : undefined;
  };
  const restored = topics.map((topic): Topic => {
    const { tags, markers, fields, task, ...rest } = topic;
    const someTags = known(tags, view.tags);
    const someMarkers = known(markers, view.markers);
    const someFields = Object.entries(fields ?? {}).filter(([key]) =>
      view.fields.has(key),
    );
    const blockers = task?.blockedBy?.filter((b) => ids.has(b) || view.topics.has(b));
    return {
      ...rest,
      ...(task !== undefined
        ? {
            task: { ...task, ...(blockers !== undefined ? { blockedBy: blockers } : {}) },
          }
        : {}),
      ...(someTags !== undefined ? { tags: someTags } : {}),
      ...(someMarkers !== undefined ? { markers: someMarkers } : {}),
      ...(someFields.length > 0 ? { fields: Object.fromEntries(someFields) } : {}),
    };
  });
  const relations = (
    isList(before['relations']) ? (before['relations'] as readonly Relation[]) : []
  ).filter(
    // Only what the deletion took: links with an end in the branch.
    (r) =>
      isRecord(r) &&
      typeof r.label === 'string' &&
      !view.relations.has(r.id) &&
      (ids.has(r.from) || ids.has(r.to)),
  );
  // Waiting for it again - on top of whatever each waits for by now.
  const blockedBy = (isList(before['blockedBy']) ? before['blockedBy'] : []).flatMap(
    (entry) => {
      if (!isRecord(entry) || !isList(entry['ids'])) return [];
      const waiting = view.topics.get(entry['id'] as TopicId);
      if (waiting === undefined) return [];
      const now = waiting.task?.blockedBy ?? [];
      const back = (entry['ids'] as readonly TopicId[]).filter(
        (b) => ids.has(b) && !now.includes(b),
      );
      return back.length > 0 ? [{ id: waiting.id, ids: [...now, ...back] }] : [];
    },
  );
  const path = (
    isList(before['parentPath']) ? (before['parentPath'] as readonly TopicId[]) : []
  ).filter((p) => view.topics.has(p));
  return {
    operations: [
      {
        op: 'restoreSubtree',
        topics: restored,
        relations,
        blockedBy,
        parentPath: [...path, view.root],
        index: place(before['index']),
      },
    ],
    stays: [],
  };
}

/** One change waiting for a person to look at it. */
export interface WrittenEntry extends PartRef {
  readonly by: Written['by'];
  readonly at: Written['at'];
  readonly session?: string;
  readonly written: WrittenPart;
}

/** Every direct change nobody has settled, newest write first, each one's parts in order. */
export function unreviewed(doc: Pick<MaporaDocument, 'written'>): WrittenEntry[] {
  return Object.entries(doc.written ?? {})
    .sort(([a, p], [b, q]) => (p.at > q.at ? -1 : p.at < q.at ? 1 : a > b ? -1 : 1))
    .flatMap(([proposal, write]) =>
      write.parts.flatMap((written, part) =>
        written.outcome !== undefined || changeProblem(written.change) !== undefined
          ? []
          : [
              {
                proposal,
                part,
                by: write.by,
                at: write.at,
                ...(write.session !== undefined ? { session: write.session } : {}),
                written,
              },
            ],
      ),
    );
}

/** The topic a direct change is about: where the map goes to show it. */
export function writtenTopic(change: ProposedChange): TopicId {
  return change.kind === 'add'
    ? createdBy(change)[0]!
    : change.kind === 'link'
      ? change.from
      : change.id;
}
