/**
 * What agents changed directly, as the app lists it for review: each change
 * in a line, what was there before, and whether it can still be undone
 * (ADR-0036). The rules of the undo itself are core's.
 *
 * What an agent wrote is shown as text and nothing else, with characters that
 * do not show written out.
 *
 * Pure: tested in Node.
 */
import {
  createdBy,
  planUndo,
  revealInvisible,
  undoViewOf,
  unreviewed,
  writtenTopic,
  type MaporaDocument,
  type Operation,
  type PartRef,
  type ProposalId,
  type TopicId,
  type UndoView,
  type WrittenEntry,
  type WrittenOutcome,
} from '@mapora/core';

/** One direct change, as listed. */
export interface WrittenRow extends WrittenEntry {
  readonly text: string;
  /** What was there before, where a line cannot say it: an old note, the topics deleted. */
  readonly before?: string;
  /** Why it cannot be undone now. */
  readonly problem?: string;
  /** What an undo leaves, because it was changed again since. */
  readonly stays?: string;
  /** The topic to show on the map, if one is there. */
  readonly target?: TopicId;
}

/** The most rows drawn at once. More are counted, and settled with the rest by Keep all and Undo all. */
export const ROWS_SHOWN = 200;
const MAX_BEFORE = 2000;

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
const quoted = (raw: string) => `“${cut(revealInvisible(raw).trim() || 'Untitled', 60)}”`;
const runs = (text: unknown): string =>
  Array.isArray(text)
    ? text.map((run) => String((run as { t?: unknown })?.t ?? '')).join('')
    : '';

/** The changes waiting to be looked at, newest first: at most `ROWS_SHOWN`, and how many there are. */
export function writtenRows(doc: MaporaDocument): {
  readonly rows: readonly WrittenRow[];
  readonly total: number;
} {
  const entries = unreviewed(doc);
  if (entries.length === 0) return { rows: [], total: 0 };
  const view = undoViewOf(doc);
  return {
    rows: entries.slice(0, ROWS_SHOWN).map((entry) => rowOf(view, entry)),
    total: entries.length,
  };
}

function rowOf(view: UndoView, entry: WrittenEntry): WrittenRow {
  const planned = planUndo(view, entry.written);
  const before = beforeText(entry);
  const own = writtenTopic(entry.written.change);
  const target = view.topics.has(own)
    ? own
    : (entry.written.before?.parentPath ?? []).find((id) => view.topics.has(id));
  return {
    ...entry,
    text: describe(view, entry),
    ...(before !== undefined ? { before } : {}),
    ...('refused' in planned ? { problem: planned.refused } : {}),
    ...('stays' in planned && planned.stays.length > 0
      ? { stays: planned.stays.join(', ') }
      : {}),
    ...(target !== undefined ? { target } : {}),
  };
}

function describe(view: UndoView, { written }: WrittenEntry): string {
  const { change, before } = written;
  const name = (id: TopicId | undefined) => {
    const topic = id === undefined ? undefined : view.topics.get(id);
    return topic === undefined ? 'a topic no longer here' : quoted(runs(topic.text));
  };
  switch (change.kind) {
    case 'add': {
      const n = createdBy(change).length;
      return `Added ${quoted(change.topic.text)}${n > 1 ? ` and ${n - 1} under it` : ''} under ${name(change.parent)}`;
    }
    case 'update': {
      const what: string[] = [];
      if (change.text !== undefined)
        what.push(`renamed from ${quoted(runs(before?.text))} to ${quoted(change.text)}`);
      if (change.type !== undefined)
        what.push(`made ${change.type}, was ${String(before?.type ?? 'topic')}`);
      if (change.note !== undefined) {
        what.push(
          change.note === null
            ? 'note cleared'
            : before?.note == null
              ? 'note added'
              : 'note rewritten',
        );
      }
      if (change.sources !== undefined) {
        what.push(
          change.sources === null
            ? 'sources cleared'
            : `checked against ${change.sources.length === 1 ? 'its source' : `${change.sources.length} sources`}`,
        );
      }
      if (change.link !== undefined) {
        const had = before?.link?.href;
        const was = typeof had === 'string' ? `, was ${revealInvisible(had)}` : '';
        what.push(
          change.link === null
            ? `link taken off${was}`
            : `linked to the map ${revealInvisible(change.link.href)}${was}`,
        );
      }
      const was = (before?.task ?? {}) as Readonly<Record<string, unknown>>;
      for (const [field, value] of Object.entries(change.task ?? {})) {
        const shown = (v: unknown) =>
          v == null ? 'none' : field === 'progress' ? `${String(v)}%` : String(v);
        what.push(
          `${field === 'progress' ? 'done' : field} ${shown(value)}, was ${shown(was[field])}`,
        );
      }
      return `${name(change.id)}: ${what.join('; ')}`;
    }
    case 'move':
      return before?.parent === change.parent
        ? `Moved ${name(change.id)} among the topics under ${name(change.parent)}`
        : `Moved ${name(change.id)} from under ${name(before?.parent)} to under ${name(change.parent)}`;
    case 'delete': {
      const topics = Array.isArray(before?.topics) ? before.topics : [];
      const top = topics.find((t) => t?.id === change.id);
      return `Deleted ${top === undefined ? 'a topic' : quoted(runs(top.text))}${topics.length > 1 ? ` and ${topics.length - 1} under it` : ''}`;
    }
    case 'link':
      return `Linked ${name(change.from)} to ${name(change.to)}: ${cut(revealInvisible(change.label).trim(), 60)}`;
  }
}

/** The old note, or the names that went. Kept to a size a list can hold; an undo brings all of it back. */
function beforeText({ written: { change, before } }: WrittenEntry): string | undefined {
  if (change.kind === 'update' && change.note !== undefined && before?.note != null) {
    const note = revealInvisible(runs(before.note));
    return note.trim() === '' ? undefined : cut(note, MAX_BEFORE);
  }
  if (
    change.kind === 'delete' &&
    Array.isArray(before?.topics) &&
    before.topics.length > 1
  ) {
    const names = before.topics
      .filter((t) => t?.id !== change.id)
      .map((t) => revealInvisible(runs(t?.text)).trim() || 'Untitled');
    return cut(names.join('\n'), MAX_BEFORE);
  }
  return undefined;
}

/** Keep or undo `refs` in one step. What cannot be undone now is left in the list. */
export function reviewOperations(
  refs: readonly PartRef[],
  outcome: WrittenOutcome,
): Operation[] {
  if (refs.length === 0) return [];
  // Newest write last: core takes them back from the end.
  const byWrite = new Map<ProposalId, number[]>();
  for (const { proposal, part } of refs) {
    const id = proposal as ProposalId;
    byWrite.set(id, [...(byWrite.get(id) ?? []), part]);
  }
  return [
    {
      op: 'review',
      refs: [...byWrite]
        .reverse()
        .map(([id, parts]) => ({ id, parts: parts.sort((a, b) => a - b) })),
      outcome,
      ...(outcome === 'undone' ? { whatCanBe: true } : {}),
    },
  ];
}
