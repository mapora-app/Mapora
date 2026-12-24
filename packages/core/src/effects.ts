/**
 * Primitive effects, and how to derive them from two documents.
 *
 * ADR-0003 makes `document.json` authoritative for reading and the CRDT state
 * authoritative for merging, with a CI invariant that one projects to the other
 * byte-for-byte. Something has to carry a change from the operation model into
 * the CRDT, and the obvious approach - emit effects from each of the eight
 * operation handlers - would put the meaning of "move a branch" in two places.
 * Rule 5 of the constitution says stop when that happens.
 *
 * So effects are DERIVED by diffing the document before and after. One
 * implementation, no per-operation code to keep in step, and completeness is a
 * property of the diff rather than of remembering every case. The cost is a
 * pass over the document per apply, which is the same order as the invariant
 * check already running there.
 *
 * Effects are mechanical: an adapter applies them without knowing what any
 * operation meant.
 */
import type {
  MaporaDocument,
  FieldDefinition,
  FieldId,
  MarkerId,
  MarkerLegendEntry,
  Proposal,
  ProposalId,
  Relation,
  SavedView,
  RelationId,
  Tag,
  TagId,
  Topic,
  TopicId,
  Written,
} from '@mapora/schema';

/** A topic without its structural fields - those are carried by the effects. */
export type NodeData = Omit<Topic, 'id' | 'parent' | 'order'>;

export type Effect =
  | { readonly e: 'deleteRelation'; readonly id: RelationId }
  | { readonly e: 'deleteNode'; readonly id: TopicId }
  | {
      readonly e: 'createNode';
      readonly id: TopicId;
      readonly parent: TopicId;
      readonly index: number;
    }
  | {
      readonly e: 'moveNode';
      readonly id: TopicId;
      readonly parent: TopicId;
      readonly index: number;
    }
  | { readonly e: 'setNodeData'; readonly id: TopicId; readonly data: NodeData }
  | { readonly e: 'setRelation'; readonly relation: Relation }
  /** One tag definition set, or removed with `undefined`. */
  | { readonly e: 'setTag'; readonly id: TagId; readonly tag: Tag | undefined }
  | {
      readonly e: 'setMarker';
      readonly id: MarkerId;
      readonly marker: MarkerLegendEntry | undefined;
    }
  /** One counter or habit definition set, or removed with `undefined`. */
  | {
      readonly e: 'setField';
      readonly id: FieldId;
      readonly field: FieldDefinition | undefined;
    }
  /** One saved view set, or removed with `undefined`. */
  | { readonly e: 'setView'; readonly id: string; readonly view: SavedView | undefined }
  /** One proposal set whole, or removed with `undefined`. */
  | {
      readonly e: 'setProposal';
      readonly id: ProposalId;
      readonly proposal: Proposal | undefined;
    }
  /** One write's record set whole, or removed with `undefined`. */
  | {
      readonly e: 'setWritten';
      readonly id: ProposalId;
      readonly written: Written | undefined;
    }
  /** The format version the document is written at - raised when it starts to use something newer. */
  | { readonly e: 'setFormatVersion'; readonly version: string };

export function nodeDataOf(topic: Topic): NodeData {
  const { id: _id, parent: _parent, order: _order, ...data } = topic;
  return data;
}

function childrenByParent(doc: MaporaDocument): Map<TopicId, Topic[]> {
  const map = new Map<TopicId, Topic[]>();
  for (const topic of doc.topics) {
    if (topic.parent === null) continue;
    const list = map.get(topic.parent) ?? [];
    list.push(topic);
    map.set(topic.parent, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  }
  return map;
}

/** Keys whose value differs between two records: added, changed, or (as undefined) removed. */
function changedEntries(
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>> | undefined,
): [string, unknown][] {
  if (before === after) return [];
  const changed: [string, unknown][] = [];
  for (const key of new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ])) {
    const was = before?.[key];
    const now = after?.[key];
    if (was === now) continue;
    if (JSON.stringify(was) !== JSON.stringify(now)) changed.push([key, now]);
  }
  return changed;
}

/** Did any topic present in both documents change its parent or order key? */
function structureChanged(
  before: Map<TopicId, Topic>,
  after: Map<TopicId, Topic>,
): boolean {
  for (const [id, topic] of after) {
    const was = before.get(id);
    if (was === undefined || was === topic) continue;
    if (was.parent !== topic.parent || was.order !== topic.order) return true;
  }
  return false;
}

function depthOf(byId: Map<TopicId, Topic>, id: TopicId): number {
  let depth = 0;
  let cursor = byId.get(id)?.parent ?? null;
  while (cursor !== null && depth < 10_000) {
    depth++;
    cursor = byId.get(cursor)?.parent ?? null;
  }
  return depth;
}

/**
 * The effects that turn `before` into `after`.
 *
 * Emission order matters and is deliberate:
 *
 *   1. relations that are gone or changed, so no relation dangles mid-sequence
 *   2. creates, SHALLOWEST FIRST, so a parent always exists before its child
 *   3. moves for every child of every touched parent, in final position
 *      order, parents TOP-DOWN - which makes placement idempotent rather than
 *      order-sensitive, and never a cycle
 *   4. deletes, DEEPEST FIRST and LAST of the structure: by then every topic
 *      that survives has moved out of what is being deleted
 *   5. data, for new and changed topics
 *   6. relations that are new or changed
 *
 * Step 3 over-emits: a parent whose children merely shifted gets a move for
 * each. That is deliberate - correctness first, and an adapter applying a
 * redundant move does no harm.
 *
 * Deletes came second once, before anything moved. A topic moved out of a
 * branch that the same change deletes was then deleted with the branch, and
 * the move that should have rescued it found nothing to move.
 */
export function diffToEffects(before: MaporaDocument, after: MaporaDocument): Effect[] {
  const effects: Effect[] = [];

  // 0. The vocabulary - tag, marker and field definitions - one entry at a
  // time, so two people defining different tags at once both keep theirs.
  // First, so a topic is never handed a definition that arrives after it.
  if (before.formatVersion !== after.formatVersion) {
    effects.push({ e: 'setFormatVersion', version: after.formatVersion });
  }
  for (const [id, tag] of changedEntries(before.tags, after.tags)) {
    effects.push({ e: 'setTag', id: id as TagId, tag: tag as Tag | undefined });
  }
  for (const [id, marker] of changedEntries(
    before.legend?.markers,
    after.legend?.markers,
  )) {
    effects.push({
      e: 'setMarker',
      id: id as MarkerId,
      marker: marker as MarkerLegendEntry | undefined,
    });
  }
  for (const [id, field] of changedEntries(before.fields, after.fields)) {
    effects.push({
      e: 'setField',
      id: id as FieldId,
      field: field as FieldDefinition | undefined,
    });
  }
  for (const [id, view] of changedEntries(before.views, after.views)) {
    effects.push({ e: 'setView', id, view: view as SavedView | undefined });
  }
  // Proposals likewise, one entry each: an agent proposing while a person
  // settles another proposal keeps both.
  for (const [id, proposal] of changedEntries(before.proposals, after.proposals)) {
    effects.push({
      e: 'setProposal',
      id: id as ProposalId,
      proposal: proposal as Proposal | undefined,
    });
  }

  for (const [id, written] of changedEntries(before.written, after.written)) {
    effects.push({
      e: 'setWritten',
      id: id as ProposalId,
      written: written as Written | undefined,
    });
  }

  const beforeTopics = new Map(before.topics.map((t) => [t.id, t]));
  const afterTopics = new Map(after.topics.map((t) => [t.id, t]));
  const beforeRelations = new Map((before.relations ?? []).map((r) => [r.id, r]));
  const afterRelations = new Map((after.relations ?? []).map((r) => [r.id, r]));

  // 1. Relations removed or changed.
  for (const [id, relation] of beforeRelations) {
    const next = afterRelations.get(id);
    if (next === undefined || JSON.stringify(next) !== JSON.stringify(relation)) {
      effects.push({ e: 'deleteRelation', id });
    }
  }

  const removed = [...beforeTopics.keys()].filter((id) => !afterTopics.has(id));
  const added = [...afterTopics.keys()].filter((id) => !beforeTopics.has(id));

  // Steps 2 to 4 are about STRUCTURE, and most edits have none: a rename or a
  // task change adds nothing, removes nothing and moves nothing. Then every
  // parent's child list is the one it was - same members, same order keys, and
  // order keys are unique among siblings (invariant 5), so they cannot sort
  // differently - and both steps would emit nothing. Skipping them skips two
  // whole-document child indexes and a joined string per parent: about half of
  // what a 10k rename still cost once step 5 stopped stringifying unchanged
  // topics.
  if (
    added.length > 0 ||
    removed.length > 0 ||
    structureChanged(beforeTopics, afterTopics)
  ) {
    const afterChildren = childrenByParent(after);
    // Each topic's final place among its siblings - a lookup, where a scan of
    // the sibling list per new topic would grow with the square of a big list.
    const position = new Map<TopicId, number>();
    for (const children of afterChildren.values()) {
      children.forEach((child, index) => position.set(child.id, index));
    }
    // Shallowest first, so a parent exists before its child; then in final
    // order among siblings, so each is created where it ends up - step 3
    // relies on that.
    const depth = new Map(added.map((id) => [id, depthOf(afterTopics, id)]));
    added.sort(
      (a, b) =>
        depth.get(a)! - depth.get(b)! || (position.get(a) ?? 0) - (position.get(b) ?? 0),
    );
    // 2. Creates.
    for (const id of added) {
      const topic = afterTopics.get(id)!;
      if (topic.parent === null) continue; // the root is never created this way
      effects.push({
        e: 'createNode',
        id,
        parent: topic.parent,
        index: position.get(id) ?? 0,
      });
    }

    // 3. Placement. A parent whose child list differs gets every child placed,
    // in final order: each move puts child k at index k with 0..k-1 already
    // right, so the list ends exactly right.
    //
    // Except a parent whose children are ALL new. Step 2 created them in final
    // order, each at its final index - the first at 0, each next straight
    // after the last - so they already stand in order, ahead of any old child
    // still waiting to move away. Moving them again changes nothing and cost
    // a move per topic: seeding a whole map is exactly this case, and it took
    // opening 1k topics past its 150 ms budget.
    //
    // New children were once skipped everywhere, as "placed at creation".
    // Beside OLD siblings that is wrong - those are placed only afterwards -
    // and with creates in id order, which is random, a pasted outline landed
    // out of order in the CRDT.
    //
    // Parents are placed TOP-DOWN, shallowest first. Placing a parent's
    // children moves topics under it, which the CRDT refuses as a cycle if the
    // parent is still somewhere beneath one of them - as when a branch and a
    // topic inside it swap places in one change. Top-down, everything above a
    // parent has already reached its final place when its children are
    // placed, so its ancestors are its final ancestors and none of them is a
    // topic about to move under it. In whatever order the map listed parents,
    // a property test found "Cycle move" in its first few hundred cases.
    const beforeChildren = childrenByParent(before);
    const addedSet = new Set(added);
    const touched: [TopicId, Topic[]][] = [];
    for (const [parent, children] of afterChildren) {
      const was = (beforeChildren.get(parent) ?? []).map((c) => c.id).join(',');
      const now = children.map((c) => c.id).join(',');
      if (was === now) continue;
      if (children.every((child) => addedSet.has(child.id))) continue;
      touched.push([parent, children]);
    }
    const parentDepth = new Map(
      touched.map(([parent]) => [parent, depthOf(afterTopics, parent)]),
    );
    touched.sort(([a], [b]) => parentDepth.get(a)! - parentDepth.get(b)!);
    for (const [parent, children] of touched) {
      children.forEach((child, index) => {
        effects.push({ e: 'moveNode', id: child.id, parent, index });
      });
    }

    // 4. Deletes, deepest first, now that nothing still to be kept is inside
    // them. Placement put each parent's surviving children first, so the
    // doomed ones go from the end of a list and move no one's index.
    removed.sort((a, b) => depthOf(beforeTopics, b) - depthOf(beforeTopics, a));
    for (const id of removed) effects.push({ e: 'deleteNode', id });
  }

  // 5. Data for new and changed topics.
  //
  // The same object is the same data, so it is skipped before anything is
  // serialised. `apply` keeps every topic an operation did not touch as the
  // very object it was given, so after one rename in 10k, 9,999 topics take
  // this exit instead of being stringified twice each. Purely a shortcut: an
  // identical object can only ever compare equal, so no effect changes.
  for (const [id, topic] of afterTopics) {
    const was = beforeTopics.get(id);
    if (was === topic) continue;
    const data = nodeDataOf(topic);
    if (was === undefined || JSON.stringify(nodeDataOf(was)) !== JSON.stringify(data)) {
      effects.push({ e: 'setNodeData', id, data });
    }
  }

  // 6. Relations new or changed.
  for (const [id, relation] of afterRelations) {
    const was = beforeRelations.get(id);
    if (was === relation) continue; // same object, same relation - see step 5
    if (was === undefined || JSON.stringify(was) !== JSON.stringify(relation)) {
      effects.push({ e: 'setRelation', relation });
    }
  }

  return effects;
}
