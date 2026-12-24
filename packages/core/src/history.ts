/**
 * History, and undo scoped to an actor and a session. See docs/04.
 *
 * Undo is NOT "reverse the last operation". In a document a person and an agent
 * share, that would revert someone else's work. Two rules follow:
 *
 *   - undo reverts operations whose provenance MATCHES the undoing actor, and
 *   - it does so as new forward operations, never by rewinding shared history.
 *
 * The second rule is why provenance is not restored by an undo: the undo really
 * did happen, at a real time, by a real actor, and the document should say so.
 *
 * Because an undo is recorded as an entry of its own, each entry says WHAT it
 * is. An earlier version did not, and `undoLast` took the newest outstanding
 * entry - which, after one undo, was the undo itself. A second Ctrl+Z undid
 * the first: after edits A, B, C, undo went C -> B -> C -> B and could never
 * reach A. The property test had applied the inverses directly rather than
 * through `undoLast`, so it proved the inverses right and never ran the
 * function the app calls. It now runs both, and redo.
 */
import type { ActorRef, MaporaDocument, TopicId } from '@mapora/schema';
import {
  apply,
  type Adjustment,
  type OpContext,
  type OpError,
  type Operation,
} from './operations.ts';

/**
 * `edit`: something an actor did. `undo`: an edit (or a redo) reversed.
 * `redo`: an undo reversed. Undo walks back through edits and redos; redo
 * walks back through undos.
 */
export type EntryKind = 'edit' | 'undo' | 'redo';

export interface HistoryEntry {
  readonly seq: number;
  readonly operations: readonly Operation[];
  readonly inverse: readonly Operation[];
  readonly actor: ActorRef;
  readonly session: string | undefined;
  /** Reversed since: an edit or redo undone, or an undo redone. */
  readonly undone: boolean;
  readonly kind: EntryKind;
  /** For an undo or a redo, the entry it reversed. */
  readonly reverts?: number;
}

export interface History {
  readonly entries: readonly HistoryEntry[];
  readonly nextSeq: number;
}

export const emptyHistory: History = { entries: [], nextSeq: 1 };

export interface SkippedOperation {
  readonly operation: Operation;
  readonly reason: string;
}

export interface UndoOk {
  readonly ok: true;
  readonly document: MaporaDocument;
  readonly history: History;
  readonly adjustments: readonly Adjustment[];
  /** Operations deliberately not applied, because someone else owns them now. */
  readonly skipped: readonly SkippedOperation[];
  readonly reverted: readonly number[];
}

export type UndoResult = UndoOk | { readonly ok: false; readonly error: OpError };

export function record(
  history: History,
  operations: readonly Operation[],
  inverse: readonly Operation[],
  ctx: OpContext,
  kind: EntryKind = 'edit',
  reverts?: number,
): History {
  return {
    entries: [
      ...history.entries,
      {
        seq: history.nextSeq,
        operations,
        inverse,
        actor: ctx.actor,
        session: ctx.session,
        undone: false,
        kind,
        ...(reverts !== undefined ? { reverts } : {}),
      },
    ],
    nextSeq: history.nextSeq + 1,
  };
}

function topicOf(operation: Operation): TopicId | undefined {
  return operation.op === 'patchTopic' ? operation.id : undefined;
}

/**
 * Drop inverse operations that would clobber a change someone else made since.
 *
 * Only field patches are filtered. A topic whose `changedBy` is no longer the
 * undoing actor has been edited by somebody else, and quietly reverting their
 * text is precisely the "undo touched my work" failure. Structural operations
 * are allowed through, because they already rebase: a restore whose parent is
 * gone lands at the nearest surviving ancestor and says so.
 */
function filterForActor(
  doc: MaporaDocument,
  inverse: readonly Operation[],
  actor: ActorRef,
): { keep: Operation[]; skipped: SkippedOperation[] } {
  const byId = new Map(doc.topics.map((t) => [t.id, t]));
  const keep: Operation[] = [];
  const skipped: SkippedOperation[] = [];

  for (const operation of inverse) {
    const id = topicOf(operation);
    if (id === undefined) {
      keep.push(operation);
      continue;
    }
    const topic = byId.get(id);
    if (topic === undefined) {
      skipped.push({ operation, reason: `topic ${id} no longer exists` });
      continue;
    }
    const owner = topic.provenance?.changedBy;
    if (owner !== undefined && owner !== actor) {
      skipped.push({
        operation,
        reason: `topic ${id} was last changed by ${owner}, not ${actor}`,
      });
      continue;
    }
    keep.push(operation);
  }
  return { keep, skipped };
}

/**
 * Reverse `targets`, newest first, as new forward operations. Reversing an
 * edit or a redo is an undo; reversing an undo is a redo - `as` says which
 * the new entry is.
 */
function revertEntries(
  doc: MaporaDocument,
  history: History,
  targets: readonly HistoryEntry[],
  ctx: OpContext,
  as: 'undo' | 'redo' = 'undo',
): UndoResult {
  let current = doc;
  const adjustments: Adjustment[] = [];
  const skipped: SkippedOperation[] = [];
  const reverted: number[] = [];
  let log = history;

  // Newest first: later operations must be undone before earlier ones.
  for (const entry of [...targets].sort((a, b) => b.seq - a.seq)) {
    const { keep, skipped: dropped } = filterForActor(
      current,
      entry.inverse,
      entry.actor,
    );
    skipped.push(...dropped);
    if (keep.length === 0) {
      log = markUndone(log, entry.seq);
      reverted.push(entry.seq);
      continue;
    }

    const result = apply(current, keep, ctx);
    if (!result.ok) return { ok: false, error: result.error };

    current = result.document;
    adjustments.push(...result.adjustments);
    log = record(markUndone(log, entry.seq), keep, result.inverse, ctx, as, entry.seq);
    reverted.push(entry.seq);
  }

  return { ok: true, document: current, history: log, adjustments, skipped, reverted };
}

function markUndone(history: History, seq: number): History {
  return {
    ...history,
    entries: history.entries.map((e) => (e.seq === seq ? { ...e, undone: true } : e)),
  };
}

/** Undoable: this actor's edits and redos, not yet undone. Never an undo. */
function undoable(entry: HistoryEntry): boolean {
  return entry.kind !== 'undo' && !entry.undone;
}

/** Undo the most recent operation this actor performed and has not undone. */
export function undoLast(
  doc: MaporaDocument,
  history: History,
  actor: ActorRef,
  ctx: OpContext,
): UndoResult {
  const entry = [...history.entries]
    .reverse()
    .find((e) => e.actor === actor && undoable(e));
  if (entry === undefined) {
    return {
      ok: false,
      error: { code: 'unknown-topic', message: `nothing to undo for ${actor}` },
    };
  }
  return revertEntries(doc, history, [entry], ctx);
}

/**
 * Redo the most recent undo this actor made - unless they have made a new edit
 * since. A fresh edit leaves the undone future unreachable, as in every editor:
 * redoing it on top of new work would be a guess about what was meant.
 */
export function redoLast(
  doc: MaporaDocument,
  history: History,
  actor: ActorRef,
  ctx: OpContext,
): UndoResult {
  for (const entry of [...history.entries].reverse()) {
    if (entry.actor !== actor) continue;
    if (entry.kind === 'edit') break;
    if (entry.kind === 'undo' && !entry.undone) {
      return revertEntries(doc, history, [entry], ctx, 'redo');
    }
  }
  return {
    ok: false,
    error: { code: 'unknown-topic', message: `nothing to redo for ${actor}` },
  };
}

/** How many undos this actor could redo right now. */
export function redoDepth(history: History, actor: ActorRef): number {
  let depth = 0;
  for (const entry of [...history.entries].reverse()) {
    if (entry.actor !== actor) continue;
    if (entry.kind === 'edit') break;
    if (entry.kind === 'undo' && !entry.undone) depth++;
  }
  return depth;
}

/**
 * Roll back an entire session in one step.
 *
 * This is what makes "undo everything that agent just did" a single action
 * rather than a manual cleanup - see docs/05.
 */
export function undoSession(
  doc: MaporaDocument,
  history: History,
  session: string,
  ctx: OpContext,
): UndoResult {
  const targets = history.entries.filter((e) => e.session === session && undoable(e));
  if (targets.length === 0) {
    return {
      ok: false,
      error: {
        code: 'unknown-topic',
        message: `no outstanding operations in session ${session}`,
      },
    };
  }
  return revertEntries(doc, history, targets, ctx);
}

/** How many of this actor's operations are still outstanding. */
export function undoDepth(history: History, actor: ActorRef): number {
  return history.entries.filter((e) => e.actor === actor && undoable(e)).length;
}
