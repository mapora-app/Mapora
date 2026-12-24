/**
 * What the topic panel's controls DO, as operations - kept apart from the DOM
 * so it can be tested without one, and so the panel stays a thin layer of
 * buttons over it.
 *
 * Each function returns the whole batch for one user action, for one
 * `view.run`: defining a new tag and putting it on the topic is one change,
 * undone in one step, never a tag left defined by half an undo.
 */
import type {
  MaporaDocument,
  FieldDefinition,
  FieldId,
  FieldValue,
  HabitGoal,
  Instant,
  MarkerId,
  MarkerLegendEntry,
  Operation,
  PlainDate,
  Relation,
  TagId,
  TextRun,
  TaskFields,
  TimeGoal,
  TimeLog,
  Topic,
  TopicId,
  TopicPatch,
} from '@mapora/core';
import { addMinutes, linkKind, withDayMinutes } from '@mapora/core';
import {
  STOCK_MARKERS,
  markerShapeOf,
  type MarkerShape,
  type StockMarker,
} from '@mapora/render';

// ---- priority and progress ----

/**
 * Set or clear one task field. A plain topic given task data becomes a task -
 * the rule the .mmap importer follows. Clearing it does not turn it back: by
 * then nothing says whether it was a task before, and undo already does.
 */
export function setTaskField<K extends 'priority' | 'progress'>(
  topic: Topic,
  key: K,
  value: TaskFields[K] | undefined,
): Operation[] {
  if (topic.task?.[key] === value) return [];
  const task: Record<string, unknown> = { ...topic.task };
  if (value === undefined) delete task[key];
  else task[key] = value;
  const patch: TopicPatch = {
    task: Object.keys(task).length > 0 ? (task as TaskFields) : undefined,
    ...(value !== undefined && topic.type === 'topic' ? { type: 'task' as const } : {}),
  };
  return [{ op: 'patchTopic', id: topic.id, patch }];
}

// ---- tags ----

const fold = (label: string): string => label.trim().toLocaleLowerCase();

/** The tag already called `label`, ignoring case and surrounding space. */
export function findTag(doc: MaporaDocument, label: string): TagId | undefined {
  const wanted = fold(label);
  for (const [id, tag] of Object.entries(doc.tags ?? {})) {
    if (fold(tag.label) === wanted) return id as TagId;
  }
  return undefined;
}

/**
 * An id for something new in the map's vocabulary, made from its label - and
 * a number on the end if that is taken.
 *
 * Lowercase ASCII letters, digits and hyphens, because that is what the
 * format's id pattern allows: accents come off ("Na čekanju" -> na-cekanju),
 * and a label with no Latin letters at all gets `fallback`, `fallback-2`...
 * The label keeps its own text; only the id is plain. An earlier version
 * kept letters in any script, and wrote maps the published schema rejects.
 */
function freshId(
  taken: Readonly<Record<string, unknown>>,
  label: string,
  fallback: string,
): string {
  const base =
    fold(label)
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[đ]/g, 'd')
      .replace(/[ł]/g, 'l')
      .replace(/[ø]/g, 'o')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56)
      .replace(/-+$/, '') || fallback;
  let id = base;
  for (let n = 2; id in taken; n++) id = `${base}-${n}`;
  return id;
}

export function freshTagId(doc: MaporaDocument, label: string): TagId {
  return freshId(doc.tags ?? {}, label, 'tag') as TagId;
}

/** Put the tag called `label` on `topic`, defining it first if the map has none by that name. */
export function addTag(doc: MaporaDocument, topic: Topic, label: string): Operation[] {
  const name = label.trim();
  if (name === '') return [];
  const existing = findTag(doc, name);
  const id = existing ?? freshTagId(doc, name);
  if (topic.tags?.includes(id) === true) return [];
  return [
    ...(existing === undefined
      ? [{ op: 'defineTag', id, tag: { label: name } } as const]
      : []),
    { op: 'patchTopic', id: topic.id, patch: { tags: [...(topic.tags ?? []), id] } },
  ];
}

/**
 * Take a tag off `topic`. The definition stays: it is the map's vocabulary,
 * offered again next time, the way MindManager keeps a map's tag list.
 */
export function removeTag(topic: Topic, id: TagId): Operation[] {
  const rest = (topic.tags ?? []).filter((tag) => tag !== id);
  if (rest.length === (topic.tags ?? []).length) return [];
  return [
    {
      op: 'patchTopic',
      id: topic.id,
      patch: { tags: rest.length > 0 ? rest : undefined },
    },
  ];
}

/** The labels of every tag the map defines that `topic` does not carry yet. */
export function tagSuggestions(doc: MaporaDocument, topic: Topic): string[] {
  const carried = new Set<string>(topic.tags ?? []);
  return Object.entries(doc.tags ?? {})
    .filter(([id]) => !carried.has(id))
    .map(([, tag]) => tag.label)
    .sort((a, b) => a.localeCompare(b));
}

// ---- markers ----

export interface PaletteMarker {
  /** The id the map uses for it - an existing legend entry's, or the stock one's. */
  readonly id: MarkerId;
  readonly entry: MarkerLegendEntry;
  /** Undefined for a legend marker this renderer has no shape for. */
  readonly shape: MarkerShape | undefined;
  readonly group: StockMarker['group'] | 'This map';
  /** Already in the map's legend, so using it defines nothing. */
  readonly defined: boolean;
}

/**
 * The markers to offer: the stock set, each matched to the map's own entry
 * when the map already has one that draws the same - so an imported
 * MindManager flag is reused, not duplicated - and then the map's markers
 * that are not stock, by label.
 */
export function markerPalette(doc: MaporaDocument): PaletteMarker[] {
  const legend = Object.entries(doc.legend?.markers ?? {}) as [
    MarkerId,
    MarkerLegendEntry,
  ][];
  const claimed = new Set<MarkerId>();
  const palette: PaletteMarker[] = STOCK_MARKERS.map((stock) => {
    const match = legend.find(
      ([id, entry]) => !claimed.has(id) && markerShapeOf(id, entry) === stock.shape,
    );
    if (match === undefined) {
      return {
        id: stock.id,
        entry: stock.entry,
        shape: stock.shape,
        group: stock.group,
        defined: false,
      };
    }
    claimed.add(match[0]);
    return {
      id: match[0],
      entry: match[1],
      shape: stock.shape,
      group: stock.group,
      defined: true,
    };
  });
  for (const [id, entry] of legend) {
    if (claimed.has(id)) continue;
    palette.push({
      id,
      entry,
      shape: markerShapeOf(id, entry),
      group: 'This map',
      defined: true,
    });
  }
  return palette;
}

/** Put `marker` on `topic`, or take it off; defining it first if the map does not yet. */
export function toggleMarker(topic: Topic, marker: PaletteMarker): Operation[] {
  const carried = topic.markers ?? [];
  if (carried.includes(marker.id)) {
    const rest = carried.filter((id) => id !== marker.id);
    return [
      {
        op: 'patchTopic',
        id: topic.id,
        patch: { markers: rest.length > 0 ? rest : undefined },
      },
    ];
  }
  return [
    ...(marker.defined
      ? []
      : [{ op: 'defineMarker', id: marker.id, marker: marker.entry } as const]),
    { op: 'patchTopic', id: topic.id, patch: { markers: [...carried, marker.id] } },
  ];
}

// ---- notes ----

/** The note as plain text: every run's text, in order. */
export function noteText(topic: Topic): string {
  return topic.note?.map((run) => run.t).join('') ?? '';
}

/**
 * Whether editing the note as plain text would lose anything. A run with
 * anything but text - bold, a link - would come back without it.
 */
export function noteHasFormatting(topic: Topic): boolean {
  return (topic.note ?? []).some((run) => Object.keys(run).some((key) => key !== 't'));
}

/**
 * A run as Markdown: its text in the marks for its formatting. Whitespace at
 * either end goes outside the marks - `** bold **` is not bold in Markdown.
 */
function runMarkdown(run: TextRun): string {
  const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.t)!;
  if (core === '') return run.t;
  let text = core!;
  if (run.code === true) text = text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``;
  if (run.b === true) text = `**${text}**`;
  if (run.i === true) text = `*${text}*`;
  if (run.s === true) text = `~~${text}~~`;
  if (run.href !== undefined) text = `[${text}](<${run.href}>)`;
  return `${lead}${text}${trail}`;
}

/**
 * The note as Markdown, which is what a note is: its text is Markdown
 * source (docs/02). A run carrying formatting - from an import - comes out in
 * the marks for it, so editing it loses nothing: bold stays bold.
 */
export function noteMarkdown(topic: Topic): string {
  return (topic.note ?? []).map(runMarkdown).join('');
}

/**
 * Replace the note with `markdown`, as one run of source; nothing but
 * whitespace removes it. The same Markdown the note already reads as is no
 * change - opening a formatted note and leaving it does not rewrite it.
 */
export function setNote(topic: Topic, markdown: string): Operation[] {
  const next = markdown.trim() === '' ? undefined : [{ t: markdown }];
  const unchanged =
    next === undefined ? topic.note === undefined : noteMarkdown(topic) === markdown;
  if (unchanged) return [];
  return [{ op: 'patchTopic', id: topic.id, patch: { note: next } }];
}

// ---- relations ----

export interface TopicRelation {
  readonly relation: Relation;
  /** `out`: it starts at this topic. `in`: it ends here. */
  readonly direction: 'out' | 'in';
  /** The topic at the other end. */
  readonly other: Topic;
}

/** The relations `id` takes part in - those starting there first - each with its other end. */
export function relationsOf(doc: MaporaDocument, id: TopicId): TopicRelation[] {
  const relations = doc.relations ?? [];
  if (!relations.some((r) => r.from === id || r.to === id)) return [];
  const byId = new Map(doc.topics.map((t) => [t.id, t]));
  const out: TopicRelation[] = [];
  const into: TopicRelation[] = [];
  for (const relation of relations) {
    const direction =
      relation.from === id ? 'out' : relation.to === id ? 'in' : undefined;
    if (direction === undefined) continue;
    const other = byId.get(direction === 'out' ? relation.to : relation.from);
    if (other === undefined) continue;
    (direction === 'out' ? out : into).push({ relation, direction, other });
  }
  return [...out, ...into];
}

// ---- where a topic leads ----

/**
 * Set where `topic` leads: another map's path, or a web or mail address.
 * Blank takes the link off. Backslashes - Windows' way of typing a path -
 * become forward slashes, the format's. Anything else is refused with why,
 * rather than saved for the schema to reject later.
 */
export function setLink(
  topic: Topic,
  typed: string,
): { readonly operations: Operation[] } | { readonly problem: string } {
  const href = typed.trim().split('\\').join('/');
  if (href === '') {
    return {
      operations:
        topic.link === undefined
          ? []
          : [{ op: 'patchTopic', id: topic.id, patch: { link: undefined } }],
    };
  }
  if (linkKind(href) === undefined) {
    return {
      problem:
        'A link is another map - its path from this map, ending in .mapora or .mmap - or a web or mail address.',
    };
  }
  if (topic.link?.href === href) return { operations: [] };
  return { operations: [{ op: 'patchTopic', id: topic.id, patch: { link: { href } } }] };
}

/**
 * Name a relation. Blank puts back "relates-to": the format's word for a link
 * nobody has named, because a relation always says something (docs/02).
 */
export function relabel(relation: Relation, label: string): Operation[] {
  const next = label.trim() === '' ? 'relates-to' : label.trim();
  if (next === relation.label) return [];
  return [{ op: 'patchRelation', id: relation.id, patch: { label: next } }];
}

/**
 * Move one end of a relation to another topic. Not onto the topic at its
 * other end - a link from a topic to itself says nothing - nor where it
 * already is.
 */
export function relink(relation: Relation, end: 'from' | 'to', to: TopicId): Operation[] {
  const other = end === 'from' ? relation.to : relation.from;
  if (to === other || to === relation[end]) return [];
  return [
    {
      op: 'patchRelation',
      id: relation.id,
      patch: end === 'from' ? { from: to } : { to },
    },
  ];
}

export function unlink(relation: Relation): Operation[] {
  return [{ op: 'removeRelation', id: relation.id }];
}

// ---- style ----

/**
 * Set or clear keys of a topic's style - `undefined` clears one. Keys this
 * app does not know are kept as they were: a style can come from MindManager
 * or a newer version. No style at all when nothing is left. See ADR-0024.
 */
export function setStyle(
  topic: Topic,
  changes: Readonly<Record<string, unknown>>,
): Operation[] {
  const style: Record<string, unknown> = { ...topic.style };
  let changed = false;
  for (const [key, value] of Object.entries(changes)) {
    if (JSON.stringify(style[key]) === JSON.stringify(value)) continue;
    changed = true;
    if (value === undefined) delete style[key];
    else style[key] = value;
  }
  if (!changed) return [];
  return [
    {
      op: 'patchTopic',
      id: topic.id,
      patch: { style: Object.keys(style).length > 0 ? style : undefined },
    },
  ];
}

/** The style keys this app draws: what Clear style takes off, leaving anything else it was given. */
export const DRAWN_STYLE_KEYS = [
  'fill',
  'text',
  'shape',
  'bold',
  'branch',
  'boundary',
  'callout',
] as const;

// ---- picture and attachments ----

/** Take the picture off the topic. Its file stays in the map's folder: ADR-0020. */
export function removePicture(topic: Topic): Operation[] {
  if (topic.image === undefined) return [];
  return [{ op: 'patchTopic', id: topic.id, patch: { image: undefined } }];
}

/** Show the picture `width` by `height` - see `shownSize`. */
export function resizePicture(topic: Topic, width: number, height: number): Operation[] {
  const image = topic.image;
  if (image === undefined || (image.width === width && image.height === height))
    return [];
  return [
    { op: 'patchTopic', id: topic.id, patch: { image: { ...image, width, height } } },
  ];
}

/** Take off the attachment at `index` - the place a list of them shows it in. Its file stays. */
export function removeAttachment(topic: Topic, index: number): Operation[] {
  const list = topic.attachments ?? [];
  if (index < 0 || index >= list.length) return [];
  const rest = list.filter((_, i) => i !== index);
  return [
    {
      op: 'patchTopic',
      id: topic.id,
      patch: { attachments: rest.length > 0 ? rest : undefined },
    },
  ];
}

/** Take the source at `index` off the topic. The file itself is the project's, and untouched. */
export function removeSource(topic: Topic, index: number): Operation[] {
  const list = topic.sources ?? [];
  if (index < 0 || index >= list.length) return [];
  const rest = list.filter((_, i) => i !== index);
  return [
    {
      op: 'patchTopic',
      id: topic.id,
      patch: { sources: rest.length > 0 ? rest : undefined },
    },
  ];
}

// ---- counters and habits ----

/** What a new field is: everything but its label. */
export type FieldKind =
  | { readonly kind: 'counter' }
  | { readonly kind: 'habit'; readonly goal?: HabitGoal }
  | { readonly kind: 'time'; readonly goal?: TimeGoal };

/**
 * A time goal as a definition writes it: `minutes` only when there is a goal,
 * `per` only when it is not the week a time field counts by otherwise.
 */
export function timeGoalFields(goal: TimeGoal): {
  readonly minutes?: number;
  readonly per?: TimeGoal['per'];
} {
  return {
    ...(goal.minutes !== undefined && goal.minutes > 0
      ? { minutes: Math.round(goal.minutes) }
      : {}),
    ...(goal.per !== 'week' ? { per: goal.per } : {}),
  };
}

/**
 * A goal as a definition writes it, in its shortest form: nothing for once a
 * day - so a plain daily habit stays readable by 0.2.0 - `per` only when not
 * a day, `times` only when not one.
 */
export function goalFields(goal: HabitGoal): {
  readonly times?: number;
  readonly per?: HabitGoal['per'];
} {
  return {
    ...(goal.times !== 1 ? { times: goal.times } : {}),
    ...(goal.per !== 'day' ? { per: goal.per } : {}),
  };
}

/** The field already called `label`, ignoring case and surrounding space. */
export function findField(doc: MaporaDocument, label: string): FieldId | undefined {
  const wanted = fold(label);
  for (const [id, field] of Object.entries(doc.fields ?? {})) {
    if (fold(field.label) === wanted) return id as FieldId;
  }
  return undefined;
}

export function freshFieldId(doc: MaporaDocument, label: string): FieldId {
  return freshId(doc.fields ?? {}, label, 'field') as FieldId;
}

function startingValue(field: FieldDefinition): FieldValue {
  return field.kind === 'counter'
    ? { count: 0 }
    : field.kind === 'time'
      ? { logged: {} }
      : { done: [] };
}

function withField(
  topic: Topic,
  id: FieldId,
  value: FieldValue | undefined,
): Operation[] {
  const fields: Record<string, FieldValue> = { ...topic.fields };
  if (value === undefined) delete fields[id];
  else fields[id] = value;
  return [
    {
      op: 'patchTopic',
      id: topic.id,
      patch: { fields: Object.keys(fields).length > 0 ? fields : undefined },
    },
  ];
}

/**
 * Put the field called `label` on `topic`, at zero or with no days yet -
 * defining it as `kind` first if the map has none by that name. A field the
 * map has keeps its own kind; `kind` only says what a NEW one is.
 */
export function addField(
  doc: MaporaDocument,
  topic: Topic,
  label: string,
  kind: FieldKind,
): Operation[] {
  const name = label.trim();
  if (name === '') return [];
  const existing = findField(doc, name);
  if (existing !== undefined) {
    if (topic.fields?.[existing] !== undefined) return [];
    return withField(topic, existing, startingValue(doc.fields![existing]!));
  }
  const id = freshFieldId(doc, name);
  const field: FieldDefinition =
    kind.kind === 'counter'
      ? { label: name, kind: 'counter' }
      : kind.kind === 'time'
        ? { label: name, kind: 'time', ...timeGoalFields(kind.goal ?? { per: 'week' }) }
        : {
            label: name,
            kind: 'habit',
            ...goalFields(kind.goal ?? { times: 1, per: 'day' }),
          };
  return [
    { op: 'defineField', id, field },
    ...withField(topic, id, startingValue(field)),
  ];
}

/** Take a field off `topic`. The definition stays, offered again next time. */
export function removeField(topic: Topic, id: FieldId): Operation[] {
  return topic.fields?.[id] === undefined ? [] : withField(topic, id, undefined);
}

/** Set a counter. A count is whole: anything else is rounded, and NaN is no change. */
export function setCount(topic: Topic, id: FieldId, count: number): Operation[] {
  const value = topic.fields?.[id];
  if (value === undefined || !('count' in value) || !Number.isFinite(count)) return [];
  const whole = Math.round(count);
  return whole === value.count ? [] : withField(topic, id, { count: whole });
}

/** Tick a habit's day, or untick it - every tick it has. The days stay ascending. */
export function toggleDay(topic: Topic, id: FieldId, day: PlainDate): Operation[] {
  const value = topic.fields?.[id];
  if (value === undefined || !('done' in value)) return [];
  const done = value.done.includes(day)
    ? value.done.filter((d) => d !== day)
    : [...value.done, day].sort();
  return withField(topic, id, { done });
}

/** One more tick on `day` - another glass of water - kept beside the day's others. */
export function addTick(topic: Topic, id: FieldId, day: PlainDate): Operation[] {
  const value = topic.fields?.[id];
  if (value === undefined || !('done' in value)) return [];
  return withField(topic, id, { done: [...value.done, day].sort() });
}

/** One tick fewer on `day`; with none left, the day is not done. */
export function removeTick(topic: Topic, id: FieldId, day: PlainDate): Operation[] {
  const value = topic.fields?.[id];
  if (value === undefined || !('done' in value)) return [];
  const at = value.done.lastIndexOf(day);
  if (at === -1) return [];
  return withField(topic, id, {
    done: [...value.done.slice(0, at), ...value.done.slice(at + 1)],
  });
}

// ---- time ----

/** A time field's value on `topic`, if it carries one. */
function timeOf(
  topic: Topic,
  id: FieldId,
): { readonly logged: TimeLog; readonly running?: Instant } | undefined {
  const value = topic.fields?.[id];
  return value !== undefined && 'logged' in value ? value : undefined;
}

/** The value with a new log, the timer as it was. */
function withLog(
  value: { readonly logged: TimeLog; readonly running?: Instant },
  logged: TimeLog,
): FieldValue {
  return { logged, ...(value.running !== undefined ? { running: value.running } : {}) };
}

/** `minutes` more on `day` - or fewer, if negative, never below none. */
export function logMinutes(
  topic: Topic,
  id: FieldId,
  day: PlainDate,
  minutes: number,
): Operation[] {
  const value = timeOf(topic, id);
  if (value === undefined || !Number.isFinite(minutes) || Math.round(minutes) === 0)
    return [];
  const logged = addMinutes(value.logged, day, minutes);
  return withField(topic, id, withLog(value, logged));
}

/** `day`'s minutes set to `minutes` - a correction; 0 takes the day out. */
export function setDayMinutes(
  topic: Topic,
  id: FieldId,
  day: PlainDate,
  minutes: number,
): Operation[] {
  const value = timeOf(topic, id);
  if (value === undefined || !Number.isFinite(minutes)) return [];
  const whole = Math.max(0, Math.round(minutes));
  if ((value.logged[day] ?? 0) === whole) return [];
  return withField(topic, id, withLog(value, withDayMinutes(value.logged, day, whole)));
}

/** Start the timer at `at`. One already running keeps its start. */
export function startTimer(topic: Topic, id: FieldId, at: Instant): Operation[] {
  const value = timeOf(topic, id);
  if (value === undefined || value.running !== undefined) return [];
  return withField(topic, id, { logged: value.logged, running: at });
}

/**
 * Stop the timer and log `minutes` to `day`, in one step: one undo puts the
 * timer back running and the minutes back off. 0 minutes stops it, logging
 * nothing - which is how a timer started by mistake is thrown away.
 */
export function stopTimer(
  topic: Topic,
  id: FieldId,
  day: PlainDate,
  minutes: number,
): Operation[] {
  const value = timeOf(topic, id);
  if (value === undefined || value.running === undefined) return [];
  const add = Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
  return withField(topic, id, {
    logged: add > 0 ? addMinutes(value.logged, day, add) : value.logged,
  });
}

/** The labels of the map's fields `topic` does not carry yet. */
export function fieldSuggestions(doc: MaporaDocument, topic: Topic): string[] {
  return Object.entries(doc.fields ?? {})
    .filter(([id]) => topic.fields?.[id] === undefined)
    .map(([, field]) => field.label)
    .sort((a, b) => a.localeCompare(b));
}
