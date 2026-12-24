/**
 * A mirror: a branch of the map that shows what another system holds - a
 * GitHub repository's issues, a Linear team's - and is brought up to date
 * each time it is synced (ADR-0027).
 *
 * The system is the truth for what the mirror shows: a synced topic's name,
 * type, task dates, progress and priority, its web link, the labels it
 * carries, where it sits and in what order. Everything else is the person's:
 * subtopics they add under a synced topic, tags of their own, a task's
 * estimate - and notes. Asked to, the sync writes the system's text to a
 * note, and keeps it up to date only while the note is still what it wrote:
 * edited, the note is the person's from then on. A sync changes only what it
 * owns, so the map can carry the person's thinking about an issue beside the
 * issue itself.
 *
 * Every synced topic is marked in its `ext` with the source and the item's
 * key, and its id is derived from both by the caller's `idOf` - the same on
 * every device - so syncing twice, or on two machines, updates one topic and
 * never makes a second. An item gone from the source takes its topic with
 * it, unless the person put something of their own under it: then the topic
 * stays, theirs now, unmarked.
 *
 * What comes from the system is written by strangers - anyone can open an
 * issue on a public repository - so it goes in as text and nothing else: a
 * web link only if it is http or https, dates only if real, numbers only in
 * range, names and notes cut to the length the format's tools allow.
 *
 * Pure: the fetching is the caller's.
 */
import {
  apply,
  dayFromNumber,
  dayNumber,
  linkKind,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Operation,
  type PlainDate,
  type TagId,
  type TaskFields,
  type Topic,
  type TopicId,
  type TopicPatch,
  type TopicType,
} from '@mapora/core';

/** Where in a synced topic's `ext` the mirror keeps what it needs. */
export const MIRROR_EXT = 'mapora.mirror';

/** One thing a source holds - an issue, a pull request, a milestone - as the map shows it. */
export interface MirrorItem {
  /** Unique in its source and stable across fetches: the system's own id. */
  readonly key: string;
  /** The item it sits under; absent, under the mirror's own topic. */
  readonly parent?: string;
  readonly text: string;
  /** Default `topic`. */
  readonly type?: TopicType;
  /** Where it is in the system - opened in the browser from the map. */
  readonly url?: string;
  /** The system's own text - written to the note only when the sync was asked to. */
  readonly note?: string;
  readonly start?: string;
  readonly due?: string;
  /** 0 to 100. */
  readonly progress?: number;
  /** 1 to 5. */
  readonly priority?: number;
  /** Shown as tags. */
  readonly labels?: readonly string[];
  /** Keys of items it waits for. */
  readonly blockedBy?: readonly string[];
}

/** What a source holds, in the order the map shows it. */
export interface MirrorSource {
  /** Which source - `github:owner/repo`, `linear:ENG`. */
  readonly key: string;
  /** The mirror's own topic's name. */
  readonly title: string;
  readonly url?: string;
  readonly items: readonly MirrorItem[];
}

export interface MirrorOptions {
  /** A topic id for a key - derived, so the same on every device. */
  readonly idOf: (key: string) => TopicId;
  /** Where the mirror's own topic goes when it is first made. Default: the central topic. */
  readonly under?: TopicId;
  /** Write each item's text to its note. */
  readonly notes?: boolean;
}

/** What a sync would change, by name. */
export interface MirrorReport {
  readonly added: readonly string[];
  readonly updated: readonly string[];
  readonly removed: readonly string[];
  /** Gone from the source, kept because the person put something under them. */
  readonly kept: readonly string[];
  /** Items left out, and why. */
  readonly skipped: readonly string[];
}

export interface MirrorPlan {
  readonly operations: readonly Operation[];
  readonly report: MirrorReport;
}

/** What a synced topic's `ext` holds. */
interface Mark {
  readonly source: string;
  readonly key: string;
  /** The tags the source put on it last time - taken off when the source takes them off. */
  readonly tags?: readonly string[];
  /**
   * A fingerprint of the note the sync last wrote. A note that no longer
   * matches it was edited by the person, and is theirs.
   */
  readonly note?: string;
}

const MAX_TEXT = 10_000;
const MAX_NAME = 1_000;
const LAST = Number.MAX_SAFE_INTEGER;
const TYPES: readonly TopicType[] = [
  'topic',
  'task',
  'decision',
  'question',
  'risk',
  'idea',
  'reference',
];
/** Only for planning: what the caller applies is stamped with its own context. */
const PLANNING = {
  actor: 'local:mirror' as ActorRef,
  at: '1970-01-01T00:00:00.000Z' as Instant,
};

function markOf(topic: Topic): Mark | undefined {
  const mark = topic.ext?.[MIRROR_EXT];
  if (typeof mark !== 'object' || mark === null) return undefined;
  const m = mark as Record<string, unknown>;
  if (typeof m['source'] !== 'string' || typeof m['key'] !== 'string') return undefined;
  const tags = Array.isArray(m['tags'])
    ? m['tags'].filter((t): t is string => typeof t === 'string')
    : undefined;
  const note = typeof m['note'] === 'string' ? m['note'] : undefined;
  return {
    source: m['source'],
    key: m['key'],
    ...(tags !== undefined ? { tags } : {}),
    ...(note !== undefined ? { note } : {}),
  };
}

/**
 * A note's text as a short fingerprint: FNV-1a, twice over. Only ever
 * compared with what this sync wrote before, so it needs to tell an edit
 * from no edit, not to resist anyone.
 */
function fingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193 + 2 * i + 1) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

const noteText = (topic: Topic): string | undefined =>
  topic.note === undefined ? undefined : topic.note.map((r) => r.t).join('');

const plain = (topic: Topic) => topic.text.map((r) => r.t).join('');
/** A value with its objects' keys in order: equal values compare equal however they were built. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => [k, canonical(v)]),
  );
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

function date(value: string | undefined): PlainDate | undefined {
  if (value === undefined) return undefined;
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  return dayFromNumber(dayNumber(day as PlainDate)) === day
    ? (day as PlainDate)
    : undefined;
}

function whole(value: number | undefined, min: number, max: number): number | undefined {
  return value !== undefined && Number.isInteger(value) && value >= min && value <= max
    ? value
    : undefined;
}

/** A label as a tag id: as the app makes one, plain ASCII, numbered when taken. */
function tagIdFor(taken: Readonly<Record<string, unknown>>, label: string): TagId {
  const base =
    label
      .trim()
      .toLocaleLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[đ]/g, 'd')
      .replace(/[ł]/g, 'l')
      .replace(/[ø]/g, 'o')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56)
      .replace(/-+$/, '') || 'tag';
  let id = base;
  for (let n = 2; id in taken; n++) id = `${base}-${n}`;
  return id as TagId;
}

/**
 * The edits that make `doc`'s mirror of `source` show what the source holds
 * now - made first if it has never been synced into this map.
 */
export function mirrorOperations(
  doc: MaporaDocument,
  source: MirrorSource,
  options: MirrorOptions,
): MirrorPlan {
  const operations: Operation[] = [];
  const skipped: string[] = [];
  let work = doc;
  const run = (operation: Operation): boolean => {
    const result = apply(work, [operation], PLANNING, { validate: false });
    if (!result.ok) return false;
    work = result.document;
    operations.push(operation);
    return true;
  };
  const topicOf = (id: TopicId) => work.topics.find((t) => t.id === id);
  // Asked once a key: one id for an item however often it is needed, even
  // from a caller whose ids are not as stable as they should be.
  const ids = new Map<string, TopicId>();
  const derive = (key: string): TopicId => {
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = options.idOf(key)));
    return id;
  };
  const idOf = (key: string) => derive(`${source.key}\n${key}`);
  const rootId = derive(source.key);

  // The items, checked: each key once, every parent one of them, no loops.
  const items = new Map<string, MirrorItem>();
  for (const item of source.items) {
    if (typeof item.key !== 'string' || item.key === '' || items.has(item.key)) {
      skipped.push(`${item.text}: no key, or one used twice`);
      continue;
    }
    items.set(item.key, item);
  }
  const parentOf = (item: MirrorItem): string | undefined =>
    item.parent !== undefined && items.has(item.parent) ? item.parent : undefined;
  const depth = new Map<string, number>();
  const depthOf = (key: string, seen = new Set<string>()): number => {
    const known = depth.get(key);
    if (known !== undefined) return known;
    const parent = parentOf(items.get(key)!);
    // A loop is cut where it closes: that item goes under the mirror's own topic.
    const d =
      parent === undefined || seen.has(parent)
        ? 0
        : 1 + depthOf(parent, new Set([...seen, key]));
    depth.set(key, d);
    return d;
  };
  for (const key of items.keys()) depthOf(key);
  const placedUnder = (item: MirrorItem): TopicId => {
    const parent = parentOf(item);
    return parent === undefined || depth.get(item.key) === 0 ? rootId : idOf(parent);
  };

  // Labels to tags: one the map already has by that name, or a new one.
  const tagFor = new Map<string, TagId>();
  for (const item of items.values()) {
    for (const raw of item.labels ?? []) {
      const label = cut(raw.trim(), 64);
      if (label === '' || tagFor.has(label.toLocaleLowerCase())) continue;
      const existing = Object.entries(work.tags ?? {}).find(
        ([, tag]) => tag.label.trim().toLocaleLowerCase() === label.toLocaleLowerCase(),
      );
      const id =
        existing !== undefined
          ? (existing[0] as TagId)
          : tagIdFor(work.tags ?? {}, label);
      if (existing === undefined) run({ op: 'defineTag', id, tag: { label } });
      tagFor.set(label.toLocaleLowerCase(), id);
    }
  }
  const tagsOf = (item: MirrorItem): TagId[] => [
    ...new Set(
      (item.labels ?? [])
        .map((raw) => tagFor.get(cut(raw.trim(), 64).toLocaleLowerCase()))
        .filter((t): t is TagId => t !== undefined),
    ),
  ];

  // The mirror's own topic, made folded: a repository's hundred issues are
  // one topic with a count until the person opens it. Where it sits, and
  // whether it is folded, are the person's once it is made.
  const rootMark: Mark = { source: source.key, key: '' };
  const rootLink =
    source.url !== undefined && linkKind(source.url) === 'web'
      ? { href: source.url }
      : undefined;
  const existingRoot = topicOf(rootId);
  if (existingRoot === undefined) {
    const under =
      options.under !== undefined && topicOf(options.under) !== undefined
        ? options.under
        : doc.root;
    run({
      op: 'createTopic',
      id: rootId,
      parent: under,
      index: LAST,
      patch: {
        text: [{ t: cut(source.title, MAX_NAME) }],
        ...(rootLink !== undefined ? { link: rootLink } : {}),
        collapsed: true,
        ext: { [MIRROR_EXT]: rootMark },
      },
    });
  } else {
    const patch: Record<string, unknown> = {};
    if (plain(existingRoot) !== cut(source.title, MAX_NAME))
      patch['text'] = [{ t: cut(source.title, MAX_NAME) }];
    if (!same(existingRoot.link, rootLink)) patch['link'] = rootLink;
    if (Object.keys(patch).length > 0)
      run({ op: 'patchTopic', id: rootId, patch: patch as TopicPatch });
  }

  // Every item: made, or brought up to date - parents first.
  const added: string[] = [];
  const updated: string[] = [];
  const ordered = [...items.values()].sort(
    (a, b) => depth.get(a.key)! - depth.get(b.key)!,
  );
  for (const item of ordered) {
    const id = idOf(item.key);
    const name = cut(item.text, MAX_NAME);
    const task: Record<string, unknown> = {};
    const start = date(item.start);
    const due = date(item.due);
    const progress = whole(item.progress, 0, 100);
    const priority = whole(item.priority, 1, 5);
    if (start !== undefined) task['start'] = start;
    if (due !== undefined && (start === undefined || due >= start)) task['due'] = due;
    if (progress !== undefined) task['progress'] = progress;
    if (priority !== undefined) task['priority'] = priority;
    const type: TopicType =
      item.type !== undefined && TYPES.includes(item.type) ? item.type : 'topic';
    const link =
      item.url !== undefined && linkKind(item.url) === 'web'
        ? { href: item.url }
        : undefined;
    const note =
      options.notes === true && item.note !== undefined && item.note.trim() !== ''
        ? cut(item.note, MAX_TEXT)
        : undefined;
    const tags = tagsOf(item);
    const under = placedUnder(item);
    const existing = topicOf(id);

    if (existing === undefined) {
      const made = run({
        op: 'createTopic',
        id,
        parent: under,
        index: LAST,
        patch: {
          text: [{ t: name }],
          type,
          ...(Object.keys(task).length > 0 ? { task: task as TaskFields } : {}),
          ...(link !== undefined ? { link } : {}),
          ...(note !== undefined ? { note: [{ t: note }] } : {}),
          ...(tags.length > 0 ? { tags } : {}),
          ext: {
            [MIRROR_EXT]: {
              source: source.key,
              key: item.key,
              ...(tags.length > 0 ? { tags } : {}),
              ...(note !== undefined ? { note: fingerprint(note) } : {}),
            },
          },
        },
      });
      if (made) added.push(name);
      else skipped.push(`${name}: could not be added`);
      continue;
    }

    const mark = markOf(existing);
    // What the person keeps: their own tags, and task fields the source does not set.
    const theirTags = (existing.tags ?? []).filter(
      (t) => !(mark?.tags ?? []).includes(t) && !tags.includes(t),
    );
    const nextTags = [...tags, ...theirTags];
    const {
      start: _s,
      due: _d,
      progress: _p,
      priority: _r,
      blockedBy: _b,
      ...theirTask
    } = existing.task ?? {};
    const nextTask = {
      ...theirTask,
      ...task,
      ...(existing.task?.blockedBy !== undefined
        ? { blockedBy: existing.task.blockedBy }
        : {}),
    };
    // The note is the sync's while it is empty or still what the sync wrote;
    // edited, it is the person's, and the fingerprint stays as it was.
    const current = noteText(existing);
    const ours =
      options.notes === true &&
      (current === undefined ||
        current.trim() === '' ||
        (mark?.note !== undefined && fingerprint(current) === mark.note));
    const notePrint = ours
      ? note !== undefined
        ? fingerprint(note)
        : undefined
      : mark?.note;
    const nextMark: Mark = {
      source: source.key,
      key: item.key,
      ...(tags.length > 0 ? { tags } : {}),
      ...(notePrint !== undefined ? { note: notePrint } : {}),
    };
    const patch: Record<string, unknown> = {};
    if (plain(existing) !== name) patch['text'] = [{ t: name }];
    if (existing.type !== type) patch['type'] = type;
    if (!same(existing.task ?? {}, nextTask))
      patch['task'] = Object.keys(nextTask).length > 0 ? nextTask : undefined;
    if (!same(existing.link, link)) patch['link'] = link;
    if (ours && current !== note)
      patch['note'] = note === undefined ? undefined : [{ t: note }];
    if (!same(existing.tags ?? [], nextTags))
      patch['tags'] = nextTags.length > 0 ? nextTags : undefined;
    if (!same(mark, nextMark)) patch['ext'] = { ...existing.ext, [MIRROR_EXT]: nextMark };
    const moves = existing.parent !== under;
    if (Object.keys(patch).length > 0)
      run({ op: 'patchTopic', id, patch: patch as TopicPatch });
    if (moves && !run({ op: 'moveTopic', id, parent: under, index: LAST }))
      skipped.push(`${name}: could not be moved`);
    if (Object.keys(patch).length > 0 || moves) updated.push(name);
  }

  // What waits for what - once every item is there to wait for.
  for (const item of ordered) {
    const id = idOf(item.key);
    const topic = topicOf(id);
    if (topic === undefined) continue;
    const blockers = [...new Set(item.blockedBy ?? [])]
      .filter((key) => key !== item.key && items.has(key))
      .map(idOf)
      .filter((blocker) => topicOf(blocker) !== undefined);
    const now = topic.task?.blockedBy ?? [];
    if (same(now, blockers)) continue;
    const { blockedBy: _b, ...rest } = topic.task ?? {};
    const task = blockers.length > 0 ? { ...rest, blockedBy: blockers } : rest;
    run({
      op: 'patchTopic',
      id,
      patch: { task: Object.keys(task).length > 0 ? (task as TaskFields) : undefined },
    });
    if (!updated.includes(plain(topic)) && !added.includes(plain(topic)))
      updated.push(plain(topic));
  }

  // In the source's order: each parent's synced subtopics first, the person's after.
  for (const parent of [rootId, ...ordered.map((item) => idOf(item.key))]) {
    const want = ordered
      .filter((item) => placedUnder(item) === parent)
      .map((item) => idOf(item.key));
    const wantSet = new Set(want);
    const now = work.topics
      .filter((t) => t.parent === parent && wantSet.has(t.id))
      .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
      .map((t) => t.id);
    const children = work.topics
      .filter((t) => t.parent === parent)
      .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
      .map((t) => t.id);
    if (same(now, want) && same(children.slice(0, want.length), want)) continue;
    want.forEach((id, index) => run({ op: 'moveTopic', id, parent, index }));
  }

  // Gone from the source: removed - unless the person put something under it.
  const removed: string[] = [];
  const kept: string[] = [];
  const wanted = new Set([...items.keys()].map(idOf));
  const gone = work.topics.filter((t) => {
    const mark = markOf(t);
    return (
      mark !== undefined &&
      mark.source === source.key &&
      mark.key !== '' &&
      !wanted.has(t.id)
    );
  });
  for (const topic of gone) {
    const current = topicOf(topic.id);
    if (current === undefined) continue; // went with a branch above it
    const below = subtree(work, current.id);
    const theirs = below.some((t) => {
      const mark = markOf(t);
      return mark === undefined || mark.source !== source.key;
    });
    if (theirs) {
      // Theirs now: the mark comes off, and with it the source's say over it.
      const { [MIRROR_EXT]: _m, ...ext } = current.ext ?? {};
      run({
        op: 'patchTopic',
        id: current.id,
        patch: { ext: Object.keys(ext).length > 0 ? ext : undefined },
      });
      kept.push(plain(current));
    } else if (run({ op: 'deleteSubtree', id: current.id })) {
      removed.push(plain(current));
    }
  }

  return { operations, report: { added, updated, removed, kept, skipped } };
}

/** `id` and every topic under it. */
function subtree(doc: MaporaDocument, id: TopicId): Topic[] {
  const out: Topic[] = [];
  const stack = [id];
  while (stack.length > 0) {
    const next = stack.pop()!;
    const topic = doc.topics.find((t) => t.id === next);
    if (topic === undefined) continue;
    if (next !== id) out.push(topic);
    for (const child of doc.topics) if (child.parent === next) stack.push(child.id);
  }
  return out;
}
