/**
 * The convergence fuzzer. Gate 6, and the gate on ADR-0002.
 *
 * Random operation sequences across simulated replicas, delivered in random
 * orders with partitions, duplicates and replays. After quiescence it asserts
 * the properties from docs/04-collaboration-and-crdt.md:
 *
 *   convergence  - every replica's canonical bytes are identical
 *   invariants   - exactly one root, acyclic, every reference resolves
 *   no loss      - a topic nobody deleted is still reachable from the root
 *   no duplicates
 *
 * Plus two the format requires: sibling order keys unique within a parent, and
 * the projection validating against format v0.
 *
 * This drives the CRDT's PRIMITIVES directly, not core's `apply`, because its
 * job is concurrency: each replica must make independent edits while
 * partitioned, which a single-replica operation model cannot express. The
 * core-to-CRDT bridge is asserted separately by the duality test.
 *
 * Everything is driven by a seeded PRNG, so a failure is reproducible from its
 * seed alone - which is what makes shrinking possible.
 */
import { validateDocument } from '@mapora/schema/validate';
import {
  documentIdFromBytes,
  orderKeyAt,
  topicIdFromBytes,
  type MaporaDocument,
  type NodeData,
  type Topic,
  type TopicId,
} from '@mapora/core';
import type { CrdtDocument, CrdtFactory, CrdtVersion } from './port.ts';
import { canonicalBytes } from './loro.ts';

/** mulberry32: small, fast, and deterministic from a 32-bit seed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface FuzzConfig {
  readonly seed: number;
  readonly replicas: number;
  readonly operations: number;
  readonly syncChance: number;
  readonly replayChance: number;
}

export const DEFAULT_CONFIG: Omit<FuzzConfig, 'seed'> = {
  replicas: 3,
  operations: 60,
  syncChance: 0.25,
  replayChance: 0.1,
};

export interface FuzzFailure {
  readonly property: string;
  readonly detail: string;
}

export interface FuzzResult {
  readonly seed: number;
  readonly operations: number;
  readonly failures: readonly FuzzFailure[];
  readonly log: readonly string[];
}

const TEXTS = ['', 'a', 'Pregled', 'Ćirilica ćčšđž', 'نص', '日本語', '👨‍👩‍👧‍👦'];

const ROOT_ID = topicIdFromBytes(new Uint8Array(16));

function seedDocument(): MaporaDocument {
  return {
    formatVersion: '0.1.0',
    id: documentIdFromBytes(new Uint8Array(16)),
    root: ROOT_ID,
    topics: [
      {
        id: ROOT_ID,
        parent: null,
        order: orderKeyAt(0),
        text: [{ t: 'Root' }],
        type: 'topic',
      },
    ],
    relations: [],
  };
}

interface Harness {
  readonly replicas: CrdtDocument[];
  readonly deleted: Set<TopicId>;
  readonly created: Set<TopicId>;
  /**
   * Every parent each topic was ever placed under, at creation and on each move.
   *
   * Needed because a topic can legitimately vanish in two ways the deleted set
   * cannot see, both involving a replica that had not yet observed the topic
   * when it deleted the subtree the topic was in: created under a
   * concurrently-deleted parent, or MOVED under one.
   */
  readonly everParents: Map<TopicId, Set<TopicId>>;
  readonly log: string[];
  readonly sent: Uint8Array[];
  mint: () => TopicId;
}

/**
 * Topics that may legitimately be absent: those deleted, plus those ever placed
 * under one.
 *
 * This deliberately UNDER-reports: a topic that passed through a doomed parent
 * and was moved somewhere safe is exempted, even though losing it would be a
 * real bug. Under-reporting is the right direction for a fuzzer - one that cries
 * wolf gets muted, and then it protects nothing. What it still catches at full
 * force is a topic created, never moved into anything deleted, never deleted,
 * and gone.
 */
function deletedClosure(h: Harness): Set<TopicId> {
  const closure = new Set(h.deleted);
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of h.created) {
      if (closure.has(id)) continue;
      for (const parent of h.everParents.get(id) ?? []) {
        if (closure.has(parent)) {
          closure.add(id);
          grew = true;
          break;
        }
      }
    }
  }
  return closure;
}

function recordPlacement(h: Harness, topic: TopicId, parent: TopicId): void {
  const set = h.everParents.get(topic) ?? new Set<TopicId>();
  set.add(parent);
  h.everParents.set(topic, set);
}

function parentMap(doc: MaporaDocument): Map<TopicId, TopicId | null> {
  return new Map(doc.topics.map((t) => [t.id, t.parent]));
}

function isAncestor(
  parents: Map<TopicId, TopicId | null>,
  maybeAncestor: TopicId,
  topic: TopicId,
): boolean {
  let cursor: TopicId | null | undefined = topic;
  let guard = 0;
  while (cursor != null && guard++ < 10_000) {
    if (cursor === maybeAncestor) return true;
    cursor = parents.get(cursor) ?? null;
  }
  return false;
}

function subtree(doc: MaporaDocument, root: TopicId): TopicId[] {
  const children = new Map<TopicId, TopicId[]>();
  for (const topic of doc.topics) {
    if (topic.parent === null) continue;
    const list = children.get(topic.parent) ?? [];
    list.push(topic.id);
    children.set(topic.parent, list);
  }
  const out: TopicId[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const id = stack.pop()!;
    out.push(id);
    for (const child of children.get(id) ?? []) stack.push(child);
  }
  return out;
}

function pick<T>(rand: () => number, items: readonly T[]): T | undefined {
  if (items.length === 0) return undefined;
  return items[Math.floor(rand() * items.length) % items.length];
}

function dataOf(topic: Topic | undefined, overrides: Partial<NodeData> = {}): NodeData {
  const base: NodeData = {
    text: topic?.text ?? [{ t: '' }],
    type: topic?.type ?? 'topic',
    ...(topic?.task !== undefined ? { task: topic.task } : {}),
    ...(topic?.ext !== undefined ? { ext: topic.ext } : {}),
  };
  return { ...base, ...overrides };
}

function applyOperation(h: Harness, rand: () => number): void {
  const index = Math.floor(rand() * h.replicas.length) % h.replicas.length;
  const replica = h.replicas[index]!;
  const doc = replica.project();
  const root = replica.rootTopic();
  const live = doc.topics.map((t) => t.id);
  const movable = live.filter((id) => id !== root);
  const byId = new Map(doc.topics.map((t) => [t.id, t]));
  const kind = rand();

  if (kind < 0.3) {
    const parent = pick(rand, live) ?? root;
    const id = h.mint();
    replica.createChild(id, parent, 0);
    replica.setData(id, dataOf(undefined));
    h.created.add(id);
    recordPlacement(h, id, parent);
    h.log.push(`r${index}: create under ${parent.slice(0, 8)} -> ${id.slice(0, 8)}`);
  } else if (kind < 0.6) {
    const target = pick(rand, movable);
    if (target === undefined) return;
    const parents = parentMap(doc);
    // Locally valid moves only: a move under one's own descendant is rejected
    // here, so any cycle that appears comes from CONCURRENCY, which is what
    // this fuzzer exists to probe.
    const candidates = live.filter(
      (id) => id !== target && !isAncestor(parents, target, id),
    );
    const newParent = pick(rand, candidates);
    if (newParent === undefined) return;
    replica.move(target, newParent, Math.floor(rand() * 3));
    recordPlacement(h, target, newParent);
    h.log.push(`r${index}: move ${target.slice(0, 8)} under ${newParent.slice(0, 8)}`);
  } else if (kind < 0.75) {
    const target = pick(rand, movable);
    if (target === undefined) return;
    for (const id of subtree(doc, target)) h.deleted.add(id);
    replica.remove(target);
    h.log.push(`r${index}: remove ${target.slice(0, 8)}`);
  } else if (kind < 0.92) {
    const target = pick(rand, live) ?? root;
    const text = pick(rand, TEXTS) ?? '';
    replica.setData(target, dataOf(byId.get(target), { text: [{ t: text }] }));
    h.log.push(`r${index}: setText ${target.slice(0, 8)}`);
  } else {
    const target = pick(rand, live) ?? root;
    replica.setData(
      target,
      dataOf(byId.get(target), {
        type: 'task',
        task: { progress: Math.floor(rand() * 101) },
      }),
    );
    h.log.push(`r${index}: setTask ${target.slice(0, 8)}`);
  }

  replica.commit();
}

function syncPair(
  h: Harness,
  rand: () => number,
  versions: (CrdtVersion | undefined)[],
): void {
  const n = h.replicas.length;
  const a = Math.floor(rand() * n) % n;
  let b = Math.floor(rand() * n) % n;
  if (a === b) b = (b + 1) % n;
  const from = h.replicas[a]!;
  const to = h.replicas[b]!;
  from.commit();
  const payload = from.exportSince(versions[a]);
  versions[a] = from.version();
  h.sent.push(payload);
  to.importBytes(payload);
  h.log.push(`sync r${a} -> r${b} (${payload.length} bytes)`);
}

/** Gossip snapshots until nothing changes: the quiescent state. */
function syncToQuiescence(h: Harness): void {
  for (let round = 0; round < 12; round++) {
    const before = h.replicas.map((r) => canonicalBytes(r));
    for (const from of h.replicas) {
      from.commit();
      const snapshot = from.exportSnapshot();
      for (const to of h.replicas) {
        if (to !== from) to.importBytes(snapshot);
      }
    }
    for (const r of h.replicas) r.commit();
    const after = h.replicas.map((r) => canonicalBytes(r));
    if (before.every((b, i) => b === after[i]) && new Set(after).size === 1) return;
  }
}

function check(h: Harness): FuzzFailure[] {
  const failures: FuzzFailure[] = [];
  const exempt = deletedClosure(h);
  const bytes = h.replicas.map((r) => canonicalBytes(r));

  const distinct = new Set(bytes);
  if (distinct.size !== 1) {
    const [first, second] = [...distinct];
    failures.push({
      property: 'convergence',
      detail:
        `${distinct.size} distinct documents across ${h.replicas.length} replicas.\n` +
        `--- A ---\n${first?.slice(0, 800)}\n--- B ---\n${second?.slice(0, 800)}`,
    });
  }

  for (const [i, replica] of h.replicas.entries()) {
    const doc = replica.project();

    const structuralRoots = replica.rootCount();
    if (structuralRoots !== 1) {
      failures.push({
        property: 'single-root',
        detail: `replica ${i}: underlying tree has ${structuralRoots} roots`,
      });
    }

    const live = new Set(replica.liveTopics());
    const reachable = new Set(subtree(doc, replica.rootTopic()));
    if (reachable.size !== live.size) {
      const missing = [...live].filter((id) => !reachable.has(id));
      failures.push({
        property: 'acyclic-and-reachable',
        detail:
          `replica ${i}: ${live.size} live topics, ${reachable.size} reachable from root. ` +
          `Unreachable: ${missing
            .slice(0, 6)
            .map((m) => m.slice(0, 10))
            .join(', ')}`,
      });
    }

    const ids = doc.topics.map((t) => t.id);
    if (new Set(ids).size !== ids.length) {
      failures.push({
        property: 'no-duplicates',
        detail: `replica ${i}: ${ids.length} topics, ${new Set(ids).size} distinct`,
      });
    }

    for (const id of h.created) {
      if (exempt.has(id)) continue;
      if (!live.has(id)) {
        failures.push({
          property: 'no-lost-topics',
          detail: `replica ${i}: topic ${id.slice(0, 12)} was created, never deleted, and is gone`,
        });
        break;
      }
    }

    const seen = new Map<string, string[]>();
    for (const topic of doc.topics) {
      const key = `${topic.parent ?? 'ROOT'}`;
      const list = seen.get(key) ?? [];
      list.push(topic.order);
      seen.set(key, list);
    }
    for (const [parent, orders] of seen) {
      if (new Set(orders).size !== orders.length) {
        failures.push({
          property: 'sibling-order-unique',
          detail: `replica ${i}: duplicate order keys under ${parent.slice(0, 10)}: [${orders.join(', ')}]`,
        });
        break;
      }
    }

    const validation = validateDocument(JSON.parse(canonicalBytes(replica)));
    if (!validation.ok) {
      failures.push({
        property: 'schema-valid',
        detail: `replica ${i}: ${JSON.stringify(validation.errors.slice(0, 4))}`,
      });
    }
  }

  return failures;
}

export function runFuzz(factory: CrdtFactory, config: FuzzConfig): FuzzResult {
  const rand = prng(config.seed);
  const origin = factory.fromDocument('1', seedDocument());
  origin.commit();
  const snapshot = origin.exportSnapshot();

  const replicas: CrdtDocument[] = [origin];
  for (let i = 1; i < config.replicas; i++) {
    replicas.push(factory.join(String(i + 1), snapshot));
  }

  let counter = 0;
  const h: Harness = {
    replicas,
    deleted: new Set(),
    created: new Set(),
    everParents: new Map(),
    log: [],
    sent: [],
    mint: () => {
      counter++;
      const bytes = new Uint8Array(16);
      bytes[12] = (counter >>> 24) & 0xff;
      bytes[13] = (counter >>> 16) & 0xff;
      bytes[14] = (counter >>> 8) & 0xff;
      bytes[15] = counter & 0xff;
      return topicIdFromBytes(bytes);
    },
  };
  const versions: (CrdtVersion | undefined)[] = replicas.map(() => undefined);

  for (let i = 0; i < config.operations; i++) {
    applyOperation(h, rand);
    if (rand() < config.syncChance) syncPair(h, rand, versions);
    if (rand() < config.replayChance && h.sent.length > 0) {
      const payload = pick(rand, h.sent)!;
      const target = replicas[Math.floor(rand() * replicas.length) % replicas.length]!;
      target.importBytes(payload);
      h.log.push(`replay ${payload.length} bytes (duplicate delivery)`);
    }
  }

  syncToQuiescence(h);

  return {
    seed: config.seed,
    operations: config.operations,
    failures: check(h),
    log: h.log,
  };
}

/** Narrow a failing seed to the smallest operation count that still fails. */
export function shrink(factory: CrdtFactory, config: FuzzConfig): FuzzResult {
  let best = runFuzz(factory, config);
  if (best.failures.length === 0) return best;

  let low = 1;
  let high = config.operations;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const attempt = runFuzz(factory, { ...config, operations: mid });
    if (attempt.failures.length > 0) {
      best = attempt;
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return best;
}

export function describe(result: FuzzResult): string {
  const lines = [
    `seed ${result.seed}, ${result.operations} operations, ${result.failures.length} failure(s)`,
  ];
  for (const f of result.failures) lines.push(`\n[${f.property}] ${f.detail}`);
  lines.push('\n--- operation log ---', ...result.log);
  return lines.join('\n');
}
