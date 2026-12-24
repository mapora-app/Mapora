/**
 * The Loro adapter. See ADR-0002 and docs/04-collaboration-and-crdt.md.
 *
 * Loro's movable tree implements Kleppmann et al.'s highly-available move
 * algorithm, which is why it was chosen over Yjs: a mind map's core operation is
 * moving a branch, and concurrent reciprocal moves produce cycles in Yjs and
 * Automerge.
 *
 * The canonical `TopicId` is stored in each node's data, NOT derived from Loro's
 * `TreeID`. An earlier version derived it with a four-lane FNV expansion, which
 * worked but carried a theoretical collision risk and - more importantly - meant
 * the operation model and the CRDT disagreed about what a topic was called. Ids
 * are minted by the caller, as core's purity requires, and Loro's TreeID stays
 * Loro's private business.
 *
 * This adapter knows nothing about operations. It applies mechanical effects
 * (see core's `effects.ts`), which is what keeps the meaning of "move a branch"
 * in exactly one place.
 */
import {
  LoroDoc,
  VersionVector,
  type LoroCounter,
  type LoroMap,
  type LoroTree,
  type LoroTreeNode,
  type TreeID,
} from 'loro-crdt';
import {
  diffToEffects,
  orderKeyAt,
  serialiseDocument,
  type MaporaDocument,
  type DocumentId,
  type Effect,
  type FieldValue,
  type NodeData,
  type Relation,
  type RelationId,
  type Topic,
  type TopicId,
} from '@mapora/core';
import type { CrdtDocument, CrdtFactory, CrdtVersion } from './port.ts';

const TREE = 'topics';
const RELATIONS = 'relations';
const META = 'meta';
/** Tag definitions, one entry per tag id. */
const TAGS = 'tags';
/** Marker legend entries, one entry per marker id. */
const MARKERS = 'markers';
/** Counter and habit definitions, one entry per field id. */
const FIELDS = 'fields';
/** Agents' proposals, one entry per proposal id, each set whole. */
const PROPOSALS = 'proposals';
/** What agents changed directly, one entry per write, each set whole. */
const WRITTEN = 'written';
/** Saved views, one entry per view id. */
const VIEWS = 'views';
const ID_KEY = '__id';

/** The node-data fields the projection reconstructs. */
const DATA_KEYS = [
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
  'transclude',
  'style',
  'provenance',
  'ext',
] as const;

/**
 * Document-level fields no operation changes: written once at creation and
 * carried in the meta map. (`legend` here is the legend WITHOUT its markers.)
 *
 * Tags and markers used to be in this list, under a comment saying an
 * operation mutating one would need an effect. They now have operations
 * (`defineTag`, `defineMarker`) and maps of their own, one entry per id - a
 * whole object in meta would let the later of two replicas defining different
 * tags at once silently drop the other's.
 */
const DOC_KEYS = ['legend', 'rules', 'bindingRefs', 'ext'] as const;

/** The legend minus its markers, which live in their own map; undefined if nothing is left. */
function legendWithoutMarkers(legend: unknown): Record<string, unknown> | undefined {
  if (legend === undefined || legend === null || typeof legend !== 'object')
    return undefined;
  const rest: Record<string, unknown> = { ...(legend as Record<string, unknown>) };
  delete rest['markers'];
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/** Which of a topic's fields hold a count, days, or time: what node data keeps of them. */
type FieldKinds = Record<string, 'count' | 'done' | 'logged'>;

/**
 * Where a topic's count or habit days live: ROOT containers, named for the
 * topic and the field.
 *
 * Not inside the node's data. A container made there on two replicas at once
 * is two containers, and the merge keeps one of them - one device's counting
 * lost whole. A root container is found by its name, so both replicas reach
 * the same one: two devices each adding 1 offline come back to +2, and a day
 * ticked on each is both days. Measured with Loro before relying on it.
 */
const countName = (topic: TopicId, field: string): string => `count:${topic}:${field}`;
const daysName = (topic: TopicId, field: string): string => `done:${topic}:${field}`;

/**
 * A day ticked more than once - water, eight glasses - keeps its first tick
 * in the day set above and the rest in a counter of its own, so two devices
 * adding a glass each come back to two more, as counts do. A day's ticks are
 * its first plus the counter, while the day is in the set: clearing a day on
 * one device beats adding to it on another, and the set alone decides
 * whether a day was done, exactly as before ticks could repeat.
 */
const moreName = (topic: TopicId, field: string, day: string): string =>
  `more:${topic}:${field}:${day}`;

/**
 * A time field's days (ADR-0031), as a habit's are: the days logged in a set,
 * and each day's minutes in a counter of its own - so two devices logging
 * half an hour each on the same day come back to an hour, and a correction
 * is written as the change it makes. As with ticks, clearing a day on one
 * device beats adding to it on another: the set decides which days count.
 *
 * The timer's start is one value, last writer wins: started on one device
 * and stopped on another is stopped.
 */
const loggedName = (topic: TopicId, field: string): string => `logged:${topic}:${field}`;
const minutesName = (topic: TopicId, field: string, day: string): string =>
  `minutes:${topic}:${field}:${day}`;
const timerName = (topic: TopicId, field: string): string => `timer:${topic}:${field}`;

/** Strip undefined and prototypes, so what goes in is plain JSON. */
function clean(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

class LoroAdapter implements CrdtDocument {
  readonly peer: string;
  readonly #doc: LoroDoc;
  readonly #tree: LoroTree;

  /**
   * Live topic -> Loro's TreeID, so finding a node is a lookup, not a scan.
   *
   * The scan it replaces called `getNodes()` - a JS wrapper for EVERY node,
   * across the WASM boundary - and read each one's id until it matched. Every
   * effect looks up at least one node, so seeding a document was quadratic:
   * 68 s at 1,000 topics, and 10,000 never finished.
   *
   * It is a cache, never the truth, and it is allowed to be wrong in exactly
   * one direction: an entry may go stale (a node deleted, here or by a merge),
   * and every hit is therefore checked against the tree before it is used. A
   * stale or missing entry costs one rebuild, never a wrong answer.
   *
   * An IMPORT clears it outright. After a merge two live nodes can carry the
   * same topic id - two replicas restoring the same deleted branch - and the
   * scan answered "the first in `getNodes()` order", the same node on every
   * replica. An index that kept whichever node THIS replica made would aim
   * each replica's next edit at its own copy instead. The replicas would
   * still converge - they apply the same operations - but on a different
   * result from the one the scan produced, in exactly the case nobody would
   * think to check. Rebuilding from `getNodes()`, first wins, keeps the scan's
   * answer. The rebuild costs one pass over the nodes per import, where the
   * scan cost one per lookup.
   */
  #index: Map<TopicId, TreeID> | undefined;

  /**
   * Nodes created since this replica last committed, imported or exported:
   * nodes no other replica can have seen, and so cannot have written to.
   *
   * Writing data DELETES every field the data lacks, and Loro records a
   * delete of a key that was never there as a real operation - measured, it
   * moved the version counter and grew the snapshot. On a node nobody else
   * knows of, those deletes cannot race anything, so they are skipped. That
   * is most of an import: ten-odd absent fields per topic, ~100,000 junk
   * operations at 10k, written into the document's permanent history.
   *
   * Only fresh nodes. On a node another replica may already hold, a delete of
   * a locally absent key can still meet a concurrent set of it, and dropping
   * the delete would change how that merge resolves.
   */
  readonly #fresh = new Set<TreeID>();

  private constructor(peer: string, doc: LoroDoc) {
    this.peer = peer;
    this.#doc = doc;
    this.#tree = doc.getTree(TREE);
  }

  static blank(peer: string): LoroAdapter {
    const doc = new LoroDoc();
    doc.setPeerId(Number(peer));
    const tree = doc.getTree(TREE);
    // jitter 0 keeps minting deterministic, which keeps a failing fuzz seed
    // reproducible. Sibling ORDER keys do not come from here - see ADR-0013.
    tree.enableFractionalIndex(0);
    return new LoroAdapter(peer, doc);
  }

  /**
   * Seed a fresh CRDT from a WHOLE core document.
   *
   * An earlier version seeded only the root, which was enough for a test that
   * builds everything up through effects and quietly wrong for any caller
   * holding a real document: the CRDT had one node, the document had forty, and
   * the first effect referencing topic 4 threw. The dev harness found it.
   *
   * The rest of the document is applied through `diffToEffects` rather than a
   * second bespoke walk, so "turn a document into CRDT operations" has exactly
   * one implementation.
   */
  static fromDocument(peer: string, document: MaporaDocument): LoroAdapter {
    const adapter = LoroAdapter.blank(peer);
    const root = document.topics.find((t) => t.parent === null);
    if (root === undefined) throw new Error('document has no root topic');

    const node = adapter.#tree.createNode();
    node.data.set(ID_KEY, root.id);
    adapter.#index?.set(root.id, node.id);
    adapter.#writeData(root.id, node.data, nodeDataOfTopic(root), true);

    const meta = adapter.#doc.getMap(META);
    meta.set('formatVersion', document.formatVersion);
    meta.set('id', document.id);
    for (const key of DOC_KEYS) {
      const value =
        key === 'legend' ? legendWithoutMarkers(document.legend) : document[key];
      if (value !== undefined) meta.set(key, clean(value) as never);
    }
    const tags = adapter.#doc.getMap(TAGS);
    for (const [id, tag] of Object.entries(document.tags ?? {}))
      tags.set(id, clean(tag) as never);
    const markers = adapter.#doc.getMap(MARKERS);
    for (const [id, marker] of Object.entries(document.legend?.markers ?? {})) {
      markers.set(id, clean(marker) as never);
    }
    const fields = adapter.#doc.getMap(FIELDS);
    for (const [id, field] of Object.entries(document.fields ?? {})) {
      fields.set(id, clean(field) as never);
    }
    const proposals = adapter.#doc.getMap(PROPOSALS);
    for (const [id, proposal] of Object.entries(document.proposals ?? {})) {
      proposals.set(id, clean(proposal) as never);
    }
    const written = adapter.#doc.getMap(WRITTEN);
    for (const [id, write] of Object.entries(document.written ?? {})) {
      written.set(id, clean(write) as never);
    }
    const views = adapter.#doc.getMap(VIEWS);
    for (const [id, view] of Object.entries(document.views ?? {}))
      views.set(id, clean(view) as never);
    adapter.#doc.commit();
    adapter.#shared();

    if (document.topics.length > 1 || (document.relations?.length ?? 0) > 0) {
      const rootOnly: MaporaDocument = { ...document, topics: [root], relations: [] };
      adapter.applyEffects(diffToEffects(rootOnly, document));
    }
    return adapter;
  }

  static join(peer: string, snapshot: Uint8Array): LoroAdapter {
    const adapter = LoroAdapter.blank(peer);
    adapter.#doc.import(snapshot);
    adapter.#index = undefined; // see `#index`: an import can duplicate ids
    adapter.#migrateVocabulary();
    return adapter;
  }

  /**
   * A snapshot saved before tags and markers had maps of their own carries
   * them inside meta. Move them across, once - otherwise the first tag defined
   * afterwards would land in the new map and hide every old one.
   */
  #migrateVocabulary(): void {
    const meta = this.#doc.getMap(META);
    let moved = false;
    const legacyTags = meta.get('tags') as Record<string, unknown> | undefined;
    if (
      legacyTags !== undefined &&
      legacyTags !== null &&
      typeof legacyTags === 'object'
    ) {
      const tags = this.#doc.getMap(TAGS);
      for (const [id, tag] of Object.entries(legacyTags)) {
        if (tags.get(id) === undefined) tags.set(id, clean(tag) as never);
      }
      meta.delete('tags');
      moved = true;
    }
    const legacyLegend = meta.get('legend') as
      { markers?: Record<string, unknown> } | undefined;
    if (legacyLegend?.markers !== undefined) {
      const markers = this.#doc.getMap(MARKERS);
      for (const [id, marker] of Object.entries(legacyLegend.markers)) {
        if (markers.get(id) === undefined) markers.set(id, clean(marker) as never);
      }
      const rest = legendWithoutMarkers(legacyLegend);
      if (rest === undefined) meta.delete('legend');
      else meta.set('legend', rest as never);
      moved = true;
    }
    if (moved) this.commit();
  }

  /** `fresh`: the node is unseen by any other replica - see `#fresh`. */
  #writeData(topic: TopicId, map: LoroMap, data: NodeData, fresh: boolean): void {
    const record = data as unknown as Record<string, unknown>;
    for (const key of DATA_KEYS) {
      const value = record[key];
      if (key === 'fields') {
        this.#writeFields(topic, map, data.fields, fresh);
        continue;
      }
      if (value !== undefined) map.set(key, clean(value) as never);
      else if (!fresh) map.delete(key);
    }
  }

  /** The point other replicas may see this one's nodes: nothing is fresh now. */
  #shared(): void {
    this.#fresh.clear();
  }

  #node(topic: TopicId): LoroTreeNode {
    const hit = this.#lookup(topic);
    if (hit !== undefined) return hit;
    // Missing or stale: rebuild once and ask again. A topic that is still not
    // there is genuinely not live, which is the scan's answer too.
    this.#index = undefined;
    const again = this.#lookup(topic);
    if (again !== undefined) return again;
    throw new Error(`no live topic ${topic} on replica ${this.peer}`);
  }

  #lookup(topic: TopicId): LoroTreeNode | undefined {
    const index = (this.#index ??= this.#buildIndex());
    const treeId = index.get(topic);
    if (treeId === undefined) return undefined;
    const node = this.#tree.getNodeByID(treeId);
    if (node === undefined || node.isDeleted() || node.data.get(ID_KEY) !== topic) {
      return undefined;
    }
    return node;
  }

  /** Live nodes only, first wins - the order and the rule the scan used. */
  #buildIndex(): Map<TopicId, TreeID> {
    const index = new Map<TopicId, TreeID>();
    for (const node of this.#tree.getNodes()) {
      const id = node.data.get(ID_KEY);
      if (typeof id === 'string' && !index.has(id as TopicId))
        index.set(id as TopicId, node.id);
    }
    return index;
  }

  #idOf(node: LoroTreeNode): TopicId {
    const id = node.data.get(ID_KEY);
    if (typeof id !== 'string') throw new Error('tree node has no canonical id');
    return id as TopicId;
  }

  rootTopic(): TopicId {
    const root = this.#tree.roots()[0];
    if (root === undefined) throw new Error('document has no root');
    return this.#idOf(root);
  }

  rootCount(): number {
    return this.#tree.roots().length;
  }

  liveTopics(): readonly TopicId[] {
    return this.#tree.getNodes().map((node) => this.#idOf(node));
  }

  /**
   * Loro rejects an index past the end of the child list; core's `insertAt`
   * clamps instead. The adapter clamps too, so the two agree on what an
   * out-of-range placement means - otherwise the same operation succeeds in the
   * operation model and throws in the CRDT, and duality breaks on a detail
   * nobody would think to look for.
   */
  #clamp(parentNode: LoroTreeNode, index: number, movingOut: boolean): number {
    const count = (parentNode.children() ?? []).length;
    // A move WITHIN a parent detaches the node before bounds-checking, so the
    // list is one shorter by the time Loro looks at the index.
    const limit = movingOut ? Math.max(0, count - 1) : count;
    return Math.max(0, Math.min(Math.trunc(index), limit));
  }

  createChild(id: TopicId, parent: TopicId, index: number): void {
    const parentNode = this.#node(parent);
    const node = parentNode.createNode(this.#clamp(parentNode, index, false));
    node.data.set(ID_KEY, id);
    // Locally a live id is never duplicated - `apply` refuses `duplicate-id` -
    // so the new node is the only live one with this id and can go straight in.
    this.#index?.set(id, node.id);
    this.#fresh.add(node.id);
  }

  move(id: TopicId, parent: TopicId, index: number): void {
    const parentNode = this.#node(parent);
    const node = this.#node(id);
    const sameParent = node.parent()?.id === parentNode.id;
    node.move(parentNode, this.#clamp(parentNode, index, sameParent));
  }

  remove(id: TopicId): void {
    this.#tree.delete(this.#node(id).id);
  }

  setData(id: TopicId, data: NodeData): void {
    const node = this.#node(id);
    this.#writeData(id, node.data, data, this.#fresh.has(node.id));
  }

  setRelation(relation: Relation): void {
    this.#doc.getMap(RELATIONS).set(relation.id, clean(relation) as never);
  }

  removeRelation(id: RelationId): void {
    this.#doc.getMap(RELATIONS).delete(id);
  }

  /** Mechanical. The adapter does not know what any operation meant. */
  applyEffects(effects: readonly Effect[]): void {
    for (const effect of effects) {
      switch (effect.e) {
        case 'deleteRelation':
          this.removeRelation(effect.id);
          break;
        case 'deleteNode':
          this.remove(effect.id);
          break;
        case 'createNode':
          this.createChild(effect.id, effect.parent, effect.index);
          break;
        case 'moveNode':
          this.move(effect.id, effect.parent, effect.index);
          break;
        case 'setNodeData':
          this.setData(effect.id, effect.data);
          break;
        case 'setRelation':
          this.setRelation(effect.relation);
          break;
        case 'setTag':
          this.#setEntry(TAGS, effect.id, effect.tag);
          break;
        case 'setMarker':
          this.#setEntry(MARKERS, effect.id, effect.marker);
          break;
        case 'setField':
          this.#setEntry(FIELDS, effect.id, effect.field);
          break;
        case 'setProposal':
          this.#setEntry(PROPOSALS, effect.id, effect.proposal);
          break;
        case 'setWritten':
          this.#setEntry(WRITTEN, effect.id, effect.written);
          break;
        case 'setView':
          this.#setEntry(VIEWS, effect.id, effect.view);
          break;
        case 'setFormatVersion':
          this.#doc.getMap(META).set('formatVersion', effect.version);
          break;
      }
    }
    this.#doc.commit();
    this.#shared();
  }

  project(): MaporaDocument {
    const root = this.#tree.roots()[0];
    if (root === undefined) throw new Error('document has no root');

    const topics: Topic[] = [];
    const walk = (node: LoroTreeNode, parent: TopicId | null, position: number): void => {
      const raw = node.data.toJSON() as Record<string, unknown>;
      const topic: Record<string, unknown> = {
        id: this.#idOf(node),
        parent,
        order: orderKeyAt(position),
      };
      const id = this.#idOf(node);
      for (const key of DATA_KEYS) {
        if (raw[key] === undefined) continue;
        topic[key] =
          key === 'fields' ? this.#readFields(id, raw[key] as FieldKinds) : raw[key];
      }
      topics.push(topic as unknown as Topic);

      (node.children() ?? []).forEach((child, i) => {
        walk(child, id, i);
      });
    };
    walk(root, null, 0);

    const meta = this.#doc.getMap(META).toJSON() as Record<string, unknown>;
    const relations = Object.values(
      this.#doc.getMap(RELATIONS).toJSON() as Record<string, Relation>,
    ).sort((a, b) => (a.id < b.id ? -1 : 1));

    const document: Record<string, unknown> = {
      formatVersion:
        typeof meta['formatVersion'] === 'string' ? meta['formatVersion'] : '0.1.0',
      id: meta['id'] as DocumentId,
      root: this.#idOf(root),
      topics,
      relations,
    };
    for (const key of DOC_KEYS) {
      if (meta[key] !== undefined) document[key] = meta[key];
    }
    // An empty vocabulary projects as no field at all, as `apply` writes it.
    const tags = this.#doc.getMap(TAGS).toJSON() as Record<string, unknown>;
    if (Object.keys(tags).length > 0) document['tags'] = tags;
    const markers = this.#doc.getMap(MARKERS).toJSON() as Record<string, unknown>;
    if (Object.keys(markers).length > 0) {
      document['legend'] = { ...(document['legend'] as object | undefined), markers };
    }
    const fields = this.#doc.getMap(FIELDS).toJSON() as Record<string, unknown>;
    if (Object.keys(fields).length > 0) document['fields'] = fields;
    const proposals = this.#doc.getMap(PROPOSALS).toJSON() as Record<string, unknown>;
    if (Object.keys(proposals).length > 0) document['proposals'] = proposals;
    const written = this.#doc.getMap(WRITTEN).toJSON() as Record<string, unknown>;
    if (Object.keys(written).length > 0) document['written'] = written;
    const views = this.#doc.getMap(VIEWS).toJSON() as Record<string, unknown>;
    if (Object.keys(views).length > 0) document['views'] = views;
    return document as unknown as MaporaDocument;
  }

  #counter(topic: TopicId, field: string): LoroCounter {
    return this.#doc.getCounter(countName(topic, field));
  }

  #days(topic: TopicId, field: string): LoroMap {
    return this.#doc.getMap(daysName(topic, field));
  }

  #more(topic: TopicId, field: string, day: string): LoroCounter {
    return this.#doc.getCounter(moreName(topic, field, day));
  }

  /** A day's ticks, it being in the set: at least the first, whatever the counter says. */
  #ticks(topic: TopicId, field: string, day: string): number {
    return Math.max(1, 1 + Math.round(this.#more(topic, field, day).value));
  }

  #readFields(topic: TopicId, kinds: FieldKinds): Record<string, FieldValue> {
    const values: Record<string, FieldValue> = {};
    for (const [field, kind] of Object.entries(kinds)) {
      values[field] =
        kind === 'count'
          ? { count: this.#counter(topic, field).value }
          : kind === 'logged'
            ? this.#readTime(topic, field)
            : {
                done: Object.keys(this.#days(topic, field).toJSON() as object)
                  .sort()
                  .flatMap((day) =>
                    Array<string>(this.#ticks(topic, field, day)).fill(day),
                  ) as never,
              };
    }
    return values;
  }

  /**
   * A time field: each day in the set at its counter's minutes. A day the
   * merge left at 0 or below - two devices taking off more than there was -
   * is not shown, and the next write from here takes it out of the set.
   */
  #readTime(topic: TopicId, field: string): FieldValue {
    const logged: Record<string, number> = {};
    for (const day of Object.keys(
      this.#doc.getMap(loggedName(topic, field)).toJSON() as object,
    ).sort()) {
      const minutes = Math.round(
        this.#doc.getCounter(minutesName(topic, field, day)).value,
      );
      if (minutes > 0) logged[day] = minutes;
    }
    const running = this.#doc.getMap(timerName(topic, field)).get('running');
    return typeof running === 'string'
      ? { logged, running: running as never }
      : { logged };
  }

  /** A time field's value, written as the change from what this replica has. */
  #writeTime(
    topic: TopicId,
    field: string,
    value: {
      readonly logged: Readonly<Record<string, number>>;
      readonly running?: string;
    },
  ): void {
    const days = this.#doc.getMap(loggedName(topic, field));
    // A day taken out keeps its counter, as a habit's extra ticks do: put
    // back, it is written as a change from whatever the counter holds.
    for (const day of Object.keys(days.toJSON() as object)) {
      if (value.logged[day] === undefined) days.delete(day);
    }
    for (const [day, minutes] of Object.entries(value.logged)) {
      if (days.get(day) === undefined) days.set(day, true);
      const counter = this.#doc.getCounter(minutesName(topic, field, day));
      const change = minutes - counter.value;
      if (change !== 0) counter.increment(change);
    }
    const timer = this.#doc.getMap(timerName(topic, field));
    if (value.running === undefined) {
      if (timer.get('running') !== undefined) timer.delete('running');
    } else if (timer.get('running') !== value.running) {
      timer.set('running', value.running);
    }
  }

  /**
   * A topic's field values, written as the CHANGE from what this replica has:
   * "the count is 5" becomes "+2" on a counter at 3. That is what lets two
   * devices' counting add up, and why restoring a deleted topic, whose counter
   * was never emptied, does not count its old value twice.
   *
   * Which fields the topic carries is node data, last writer wins, like its
   * tags. A field taken off is NOT emptied: put back, its new value is written
   * as a change like any other and lands exactly. Emptying it was measured
   * to change nothing locally, and across devices it could cancel counting
   * another device did while this one was taking the field off.
   */
  #writeFields(
    topic: TopicId,
    map: LoroMap,
    values: Readonly<Record<string, FieldValue>> | undefined,
    fresh: boolean,
  ): void {
    // A node nobody has seen carries no fields yet: nothing to write. Skipping
    // it keeps seeding a map without fields as cheap as it was.
    if (values === undefined && fresh) return;
    const kinds: FieldKinds = {};
    for (const [field, value] of Object.entries(values ?? {})) {
      if ('count' in value) {
        kinds[field] = 'count';
        const counter = this.#counter(topic, field);
        const change = value.count - counter.value;
        if (change !== 0) counter.increment(change);
      } else if ('logged' in value) {
        kinds[field] = 'logged';
        this.#writeTime(topic, field, value);
      } else {
        kinds[field] = 'done';
        const days = this.#days(topic, field);
        const want = new Map<string, number>();
        for (const day of value.done) want.set(day, (want.get(day) ?? 0) + 1);
        // A day taken out of the set keeps its counter as it was: a day not in
        // the set is never read, and ticked again it is written as a change
        // from whatever the counter holds - so zeroing it here would change
        // nothing, and is not done.
        for (const day of Object.keys(days.toJSON() as object)) {
          if (!want.has(day)) days.delete(day);
        }
        for (const [day, ticks] of want) {
          if (days.get(day) === undefined) days.set(day, true);
          // Extra ticks as a change from what this replica has.
          const more = this.#more(topic, field, day);
          const change = ticks - 1 - more.value;
          if (change !== 0) more.increment(change);
        }
      }
    }
    if (Object.keys(kinds).length > 0) map.set(FIELDS, kinds as never);
    else if (!fresh) map.delete(FIELDS);
  }

  /** One vocabulary entry set, or removed with `undefined`. */
  #setEntry(container: string, id: string, value: unknown): void {
    const map = this.#doc.getMap(container);
    if (value === undefined) map.delete(id);
    else map.set(id, clean(value) as never);
  }

  commit(): void {
    this.#doc.commit();
    this.#shared();
  }

  version(): CrdtVersion {
    return this.#doc.oplogVersion() as unknown as CrdtVersion;
  }

  revision(): string {
    this.#doc.commit();
    return toBase64Url(this.#doc.oplogVersion().encode());
  }

  projectAt(revision: string): MaporaDocument | undefined {
    let wanted: VersionVector;
    try {
      wanted = VersionVector.decode(fromBase64Url(revision));
    } catch {
      return undefined;
    }
    // Back, or here; never past what this replica knows, nor beside it.
    const order = wanted.compare(this.#doc.oplogVersion());
    if (order === undefined || order > 0) return undefined;
    try {
      const then = this.#doc.forkAt(this.#doc.vvToFrontiers(wanted));
      return new LoroAdapter(this.peer, then).project();
    } catch {
      return undefined;
    }
  }

  exportSince(version: CrdtVersion | undefined): Uint8Array {
    // Exporting is how another replica learns of these nodes.
    this.#shared();
    if (version === undefined) return this.#doc.export({ mode: 'snapshot' });
    return this.#doc.export({
      mode: 'update',
      from: version as unknown as ReturnType<LoroDoc['oplogVersion']>,
    });
  }

  exportSnapshot(): Uint8Array {
    this.#shared();
    return this.#doc.export({ mode: 'snapshot' });
  }

  sharesHistoryWith(bytes: Uint8Array): boolean {
    try {
      const copy = this.#doc.fork();
      copy.import(bytes);
      return new LoroAdapter(this.peer, copy).rootCount() === 1;
    } catch {
      return false;
    }
  }

  importBytes(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.#doc.import(bytes);
    this.#index = undefined; // see `#index`: an import can duplicate ids
    this.#shared();
  }
}

function nodeDataOfTopic(topic: Topic): NodeData {
  const { id: _id, parent: _parent, order: _order, ...data } = topic;
  return data;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('not a revision');
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/**
 * A peer id for one writing session. Every replica that writes concurrently
 * needs its own - two windows, the agent, the other machine - or their
 * changes collide. Loro's ids are numbers: 52 random bits stay exact in one.
 */
export function randomPeer(): string {
  const words = crypto.getRandomValues(new Uint32Array(2));
  return String((words[0]! & 0xfffff) * 2 ** 32 + words[1]! + 1);
}

/**
 * One replica from every writer's saved state - or `undefined` when they are
 * not one map's history, so merging them would double every topic. Then the
 * caller rebuilds from the document, the last complete save, and says so.
 */
export function joinStates(
  peer: string,
  states: readonly Uint8Array[],
): CrdtDocument | undefined {
  if (states.length === 0) return undefined;
  let replica: CrdtDocument;
  try {
    replica = LoroAdapter.join(peer, states[0]!);
  } catch {
    return undefined;
  }
  for (const state of states.slice(1)) {
    if (!replica.sharesHistoryWith(state)) return undefined;
    replica.importBytes(state);
  }
  return replica;
}

export const loroFactory: CrdtFactory = {
  fromDocument: (peer, document) => LoroAdapter.fromDocument(peer, document),
  join: (peer, snapshot) => LoroAdapter.join(peer, snapshot),
};

/** Canonical bytes for a replica - what convergence and duality compare on. */
export function canonicalBytes(replica: CrdtDocument): string {
  return serialiseDocument(replica.project());
}
