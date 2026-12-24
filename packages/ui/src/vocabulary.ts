/**
 * The map's vocabulary as a whole - its tags, markers, counters and habits -
 * renamed, merged and deleted across every topic at once. The panel puts one
 * on one topic (`topic-edits.ts`); this is the list they come from.
 *
 * Each function returns the batch for one action, for one `view.run` and one
 * undo. Order matters inside it: the core refuses to remove a definition a
 * topic still carries, so a delete takes it off every topic first and removes
 * the definition last.
 */
import {
  habitGoal,
  timeGoal,
  type MaporaDocument,
  type FieldDefinition,
  type FieldId,
  type HabitGoal,
  type TimeGoal,
  type MarkerId,
  type Operation,
  type Tag,
  type TagId,
  type Topic,
} from '@mapora/core';
import {
  findField,
  findTag,
  goalFields,
  markerPalette,
  removeField,
  removeTag,
  timeGoalFields,
  type PaletteMarker,
} from './topic-edits.ts';

export interface TagEntry {
  readonly id: TagId;
  readonly tag: Tag;
  /** How many topics carry it. */
  readonly uses: number;
}

export interface FieldEntry {
  readonly id: FieldId;
  readonly field: FieldDefinition;
  readonly uses: number;
}

export interface MarkerEntry {
  readonly marker: PaletteMarker;
  readonly uses: number;
}

export interface Vocabulary {
  readonly tags: readonly TagEntry[];
  readonly fields: readonly FieldEntry[];
  /**
   * The markers the map's legend defines - the ones it has used or imported.
   * The stock set it has not touched is the app's, not the map's, and is not
   * listed: a marker gets a meaning of its own once it is in use.
   */
  readonly markers: readonly MarkerEntry[];
}

const byLabel = (a: string, b: string): number => a.localeCompare(b);

/** Everything the map defines, each with how many topics use it - counted in one pass. */
export function vocabularyOf(doc: MaporaDocument): Vocabulary {
  const tagUses = new Map<string, number>();
  const markerUses = new Map<string, number>();
  const fieldUses = new Map<string, number>();
  const bump = (counts: Map<string, number>, id: string): void => {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  for (const topic of doc.topics) {
    for (const id of topic.tags ?? []) bump(tagUses, id);
    for (const id of topic.markers ?? []) bump(markerUses, id);
    for (const id of Object.keys(topic.fields ?? {})) bump(fieldUses, id);
  }
  return {
    tags: (Object.entries(doc.tags ?? {}) as [TagId, Tag][])
      .map(([id, tag]) => ({ id, tag, uses: tagUses.get(id) ?? 0 }))
      .sort((a, b) => byLabel(a.tag.label, b.tag.label)),
    fields: (Object.entries(doc.fields ?? {}) as [FieldId, FieldDefinition][])
      .map(([id, field]) => ({ id, field, uses: fieldUses.get(id) ?? 0 }))
      .sort((a, b) => byLabel(a.field.label, b.field.label)),
    // Palette order - flags, faces, symbols, arrows, then the map's own - so
    // the list reads like the panel's markers.
    markers: markerPalette(doc)
      .filter((marker) => marker.defined)
      .map((marker) => ({ marker, uses: markerUses.get(marker.id) ?? 0 })),
  };
}

/** What a rename did - or why it did not. */
export type Rename =
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'renamed'; readonly operations: Operation[] }
  /** Tags only: the name was another tag's, so this one joins it. */
  | {
      readonly kind: 'merge';
      readonly into: string;
      readonly intoId: TagId;
      readonly operations: Operation[];
    }
  /** Fields: another one is called that already, and two kinds cannot join. */
  | { readonly kind: 'taken'; readonly by: string };

const carrying = (doc: MaporaDocument, has: (topic: Topic) => boolean): Topic[] =>
  doc.topics.filter(has);

/**
 * Rename a tag. A name another tag has already - in any capitalisation -
 * means the two are one: "todo" renamed "To do" when "To do" exists joins it,
 * every topic carrying "todo" carries "To do" instead, once, and "todo" goes.
 * The caller asks before running a merge; it touches topics, a rename does not.
 */
export function renameTag(doc: MaporaDocument, id: TagId, label: string): Rename {
  const tag = doc.tags?.[id];
  const name = label.trim();
  if (tag === undefined || name === '' || name === tag.label)
    return { kind: 'unchanged' };
  const other = findTag(doc, name);
  if (other === undefined || other === id) {
    return {
      kind: 'renamed',
      operations: [{ op: 'defineTag', id, tag: { ...tag, label: name } }],
    };
  }
  const operations: Operation[] = carrying(doc, (t) => t.tags?.includes(id) === true).map(
    (topic) => {
      const tags = topic.tags ?? [];
      // In the place of the old one, unless the topic carries both already.
      const merged = tags.includes(other)
        ? tags.filter((t) => t !== id)
        : tags.map((t) => (t === id ? other : t));
      return { op: 'patchTopic', id: topic.id, patch: { tags: merged } };
    },
  );
  operations.push({ op: 'defineTag', id, tag: undefined });
  return { kind: 'merge', into: doc.tags![other]!.label, intoId: other, operations };
}

/** Take a tag off every topic, and out of the map. */
export function deleteTag(doc: MaporaDocument, id: TagId): Operation[] {
  if (doc.tags?.[id] === undefined) return [];
  return [
    ...carrying(doc, (t) => t.tags?.includes(id) === true).flatMap((topic) =>
      removeTag(topic, id),
    ),
    { op: 'defineTag', id, tag: undefined },
  ];
}

/**
 * Rename a counter or habit. Not into another's name: two fields cannot be
 * one the way two tags can - a counter and a habit do not add up, and even
 * two counters on one topic would have to.
 */
export function renameField(doc: MaporaDocument, id: FieldId, label: string): Rename {
  const field = doc.fields?.[id];
  const name = label.trim();
  if (field === undefined || name === '' || name === field.label)
    return { kind: 'unchanged' };
  const other = findField(doc, name);
  if (other !== undefined && other !== id) {
    return { kind: 'taken', by: doc.fields![other]!.label };
  }
  return {
    kind: 'renamed',
    operations: [{ op: 'defineField', id, field: { ...field, label: name } }],
  };
}

/**
 * A habit's goal: so many times a day, week, month or year. Allowed while
 * topics carry it - the days ticked stay; only how the streak is counted from
 * them changes. Written the 0.3.0 way, so a 0.2.0 `perWeek` goes; the same
 * goal again changes nothing, whichever way it was spelled.
 */
export function setHabitGoal(
  doc: MaporaDocument,
  id: FieldId,
  goal: HabitGoal,
): Operation[] {
  const field = doc.fields?.[id];
  if (field?.kind !== 'habit') return [];
  const now = habitGoal(field);
  if (now.times === goal.times && now.per === goal.per) return [];
  const { times: _t, per: _p, perWeek: _w, ...rest } = field;
  return [{ op: 'defineField', id, field: { ...rest, ...goalFields(goal) } }];
}

/** A time field's goal changed: so many minutes a period, or none. */
export function setTimeGoal(
  doc: MaporaDocument,
  id: FieldId,
  goal: TimeGoal,
): Operation[] {
  const field = doc.fields?.[id];
  if (field?.kind !== 'time') return [];
  const now = timeGoal(field);
  const wanted = timeGoalFields(goal);
  if (now.minutes === wanted.minutes && now.per === (wanted.per ?? 'week')) return [];
  const { minutes: _m, per: _p, ...rest } = field;
  return [{ op: 'defineField', id, field: { ...rest, ...wanted } }];
}

/** Take a counter, habit or time field - and its values - off every topic, and out of the map. */
export function deleteField(doc: MaporaDocument, id: FieldId): Operation[] {
  if (doc.fields?.[id] === undefined) return [];
  return [
    ...carrying(doc, (t) => t.fields?.[id] !== undefined).flatMap((topic) =>
      removeField(topic, id),
    ),
    { op: 'defineField', id, field: undefined },
  ];
}

/**
 * Say what a marker means in this map - a red flag that means "Urgent". Its
 * shape comes from its icon or id, never its label, so it still draws the same.
 */
export function renameMarker(
  doc: MaporaDocument,
  id: MarkerId,
  label: string,
): Operation[] {
  const entry = doc.legend?.markers?.[id];
  const name = label.trim();
  if (entry === undefined || name === '' || name === entry.label) return [];
  return [{ op: 'defineMarker', id, marker: { ...entry, label: name } }];
}

/**
 * Take a marker off every topic and out of the map's legend. A stock one -
 * a flag the app offers - is still offered afterwards, under its own name.
 */
export function deleteMarker(doc: MaporaDocument, id: MarkerId): Operation[] {
  if (doc.legend?.markers?.[id] === undefined) return [];
  return [
    ...carrying(doc, (t) => t.markers?.includes(id) === true).map((topic): Operation => {
      const rest = (topic.markers ?? []).filter((m) => m !== id);
      return {
        op: 'patchTopic',
        id: topic.id,
        patch: { markers: rest.length > 0 ? rest : undefined },
      };
    }),
    { op: 'defineMarker', id, marker: undefined },
  ];
}
