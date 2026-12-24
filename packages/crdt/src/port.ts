/**
 * The CRDT port. See ADR-0002.
 *
 * `packages/core` never imports this, and this never imports a CRDT library:
 * the interface is what makes the Loro decision swappable if the convergence
 * fuzzer ever finds its tree semantics wanting.
 *
 * The primitives are deliberately MECHANICAL - create, move, remove, set data.
 * None of them knows what an operation meant. The meaning lives in core's
 * `apply`, and core's `diffToEffects` turns a document change into a list of
 * these primitives, so "what a move does" exists in exactly one place.
 *
 * Two constraints are encoded in the shape rather than left to callers:
 *
 *  - `createChild` and `move` both REQUIRE a parent. Loro's tree is a forest and
 *    permits many roots; format v0 permits exactly one. Making root-level
 *    placement unrepresentable is cheaper than detecting a second root later.
 *  - ids are passed IN, never returned. Topic identity belongs to the document
 *    model, so every replica and the operation model agree on it without
 *    coordination.
 */
import type {
  MaporaDocument,
  Effect,
  NodeData,
  Relation,
  RelationId,
  TopicId,
} from '@mapora/core';

/** An opaque version marker, used to ask for "everything since". */
export type CrdtVersion = { readonly __crdtVersion: unique symbol };

export interface CrdtDocument {
  /** This replica's peer identity. */
  readonly peer: string;

  rootTopic(): TopicId;

  /** Alive topics, root included. */
  liveTopics(): readonly TopicId[];

  /**
   * How many roots the UNDERLYING structure has.
   *
   * On the port because format v0 requires exactly one and a CRDT tree is
   * generally a forest: a port that cannot answer this cannot be checked for
   * the invariant most likely to be violated by concurrency.
   */
  rootCount(): number;

  createChild(id: TopicId, parent: TopicId, index: number): void;
  move(id: TopicId, parent: TopicId, index: number): void;
  remove(id: TopicId): void;
  setData(id: TopicId, data: NodeData): void;
  setRelation(relation: Relation): void;
  removeRelation(id: RelationId): void;

  /** Apply a batch of mechanical effects and commit. */
  applyEffects(effects: readonly Effect[]): void;

  /** The canonical projection. Convergence and duality are asserted on this. */
  project(): MaporaDocument;

  /** Flush pending local operations into the oplog. */
  commit(): void;

  version(): CrdtVersion;
  /**
   * This replica's version as text - what an agent is handed as `rev`, and
   * hands back as `baseRev` or to `diff_since`. Opaque to whoever holds it.
   */
  revision(): string;
  /**
   * The map as it was at `revision`, or `undefined` for one this replica
   * cannot go back to: malformed, or with changes it has never seen.
   */
  projectAt(revision: string): MaporaDocument | undefined;
  exportSince(version: CrdtVersion | undefined): Uint8Array;
  exportSnapshot(): Uint8Array;
  /** Must be idempotent: re-delivering the same bytes is a no-op. */
  importBytes(bytes: Uint8Array): void;
  /**
   * Whether `bytes` - another replica's state - is this map's own history. Two
   * replicas each seeded from the same document.json are not: merged, every
   * topic would be there twice, under two central topics. Checked on a copy;
   * this replica is untouched either way.
   */
  sharesHistoryWith(bytes: Uint8Array): boolean;
}

export interface CrdtFactory {
  /** Seed a new CRDT from a core document's root and document-level fields. */
  fromDocument(peer: string, document: MaporaDocument): CrdtDocument;
  /** Join an existing document from a snapshot. */
  join(peer: string, snapshot: Uint8Array): CrdtDocument;
}
