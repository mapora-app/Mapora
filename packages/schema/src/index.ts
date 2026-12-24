/**
 * Mapora format v0 - types and canonical key order.
 *
 * Zero imports, zero dependencies: this module is the root of the dependency
 * graph (see docs/01-architecture.md). The Ajv-based validator lives behind a
 * separate entry point, `@mapora/schema/validate`, so that importing the
 * types never pulls a validator into `packages/core`.
 */

/**
 * The version this code writes. A document keeps the version it was written
 * at until it uses something newer - see docs/03-file-format.md, "Versioning".
 *
 * - 0.1.0: the first format.
 * - 0.2.0: `fields` - counters and habits, defined per map, valued per topic.
 * - 0.3.0: a habit's goal is any number of times a day, week, month or year,
 *   and a day can be ticked more than once.
 * - 0.4.0: a topic's `link` - to another map, or a web or mail address.
 * - 0.5.0: a topic's `image` and `attachments` - files kept in the map's
 *   folder, named by their content.
 * - 0.6.0: `proposals` - changes an agent asked for, waiting for a person to
 *   accept or reject them.
 * - 0.7.0: `views` - filters saved by name: which topics to show.
 * - 0.8.0: time fields - minutes logged per day, a goal of so long a day,
 *   week, month or year, and a running timer.
 * - 0.9.0: a topic's `sources` - the project's files it was written from, and
 *   what they held when it was last checked against them.
 * - 0.10.0: `written` - what agents changed directly, with what was there
 *   before, for a person to keep or undo.
 * - 0.11.0: an agent's change may carry a topic's `link` - to a map its person
 *   lets agents know of.
 */
export const FORMAT_VERSION = '0.11.0' as const;

/** The first version that has `fields`; a document defining one is stamped with it. */
export const FIELDS_VERSION = '0.2.0' as const;

/**
 * The first version with habit goals - `times` and `per` - and with a day
 * ticked more than once. A document using either is stamped with it.
 */
export const HABIT_GOALS_VERSION = '0.3.0' as const;

/** The first version with a topic's `link`; a document with one is stamped with it. */
export const LINKS_VERSION = '0.4.0' as const;

/** The first version with a topic's image and attachments; a document with either is stamped with it. */
export const FILES_VERSION = '0.5.0' as const;

/** The first version with proposals; a document holding one is stamped with it. */
export const PROPOSALS_VERSION = '0.6.0' as const;

/** The first version with saved views; a document holding one is stamped with it. */
export const VIEWS_VERSION = '0.7.0' as const;

/** The first version with time fields; a document defining one is stamped with it. */
export const TIME_VERSION = '0.8.0' as const;

/** The first version with a topic's `sources`; a document with one, or proposing one, is stamped with it. */
export const SOURCES_VERSION = '0.9.0' as const;

/** The first version with `written`; a document holding one is stamped with it. */
export const WRITTEN_VERSION = '0.10.0' as const;

/** The first version with a `link` in an agent's change, waiting or recorded; a document holding one is stamped with it. */
export const PROPOSED_LINKS_VERSION = '0.11.0' as const;

/** Crockford base32, lowercase, excluding i l o u. */
export const BASE32_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz' as const;

/** 128 bits of identity at 5 bits per character. */
export const ID_BODY_LENGTH = 26 as const;

/** Minimum derived-alias length. See ADR-0008. */
export const ALIAS_MIN_LENGTH = 3 as const;

declare const brand: unique symbol;
type Brand<T, B> = T & { readonly [brand]: B };

export type TopicId = Brand<string, 'TopicId'>;
export type DocumentId = Brand<string, 'DocumentId'>;
export type RelationId = Brand<string, 'RelationId'>;
export type ProposalId = Brand<string, 'ProposalId'>;
export type TagId = Brand<string, 'TagId'>;
export type MarkerId = Brand<string, 'MarkerId'>;
export type FieldId = Brand<string, 'FieldId'>;
export type FractionalIndex = Brand<string, 'FractionalIndex'>;
export type Alias = Brand<string, 'Alias'>;

/** A calendar day, no timezone. A due date of the 28th is the 28th everywhere. */
export type PlainDate = Brand<string, 'PlainDate'>;
/** ISO 8601 duration, days and below. */
export type Duration = Brand<string, 'Duration'>;
export type Instant = Brand<string, 'Instant'>;
export type ActorRef = Brand<string, 'ActorRef'>;

export type TopicType =
  'topic' | 'task' | 'decision' | 'question' | 'risk' | 'idea' | 'reference';

export type RollupPolicy = 'inherit' | 'aggregate' | 'exclude' | 'leaf';

/**
 * Reserved in v0: validated, not executed. See ADR-0015.
 *
 * Nothing is copied - the target's subtree is referenced, so edits to the
 * target are seen wherever it appears. Cycles stop expansion rather than
 * corrupting anything, because expansion is a read-time fold with a visited
 * set, which is why this is far safer than multi-parent.
 */
export interface Transclusion {
  readonly target: TopicId;
  /** How far to expand when expansion is asked for; absent means all of it. */
  readonly depth?: number;
}

export interface TextRun {
  readonly t: string;
  readonly b?: true;
  readonly i?: true;
  readonly s?: true;
  readonly code?: true;
  readonly href?: string;
}
export type RichText = readonly TextRun[];

/** Unknown keys from a newer version or a third-party tool. Never dropped. */
export type Ext = Readonly<Record<string, unknown>>;

export interface Provenance {
  readonly createdBy: ActorRef;
  readonly createdAt: Instant;
  readonly changedBy: ActorRef;
  readonly changedAt: Instant;
  readonly session?: string;
}

export interface TaskFields {
  readonly start?: PlainDate;
  readonly due?: PlainDate;
  readonly duration?: Duration;
  readonly estimate?: Duration;
  readonly progress?: number;
  readonly owner?: ActorRef;
  readonly priority?: 1 | 2 | 3 | 4 | 5;
  readonly blockedBy?: readonly TopicId[];
}

export interface Topic {
  readonly id: TopicId;
  /** null only for the root. */
  readonly parent: TopicId | null;
  readonly order: FractionalIndex;
  readonly text: RichText;
  readonly type: TopicType;
  readonly task?: TaskFields;
  readonly tags?: readonly TagId[];
  readonly markers?: readonly MarkerId[];
  /** Values of the map's fields this topic carries - see `FieldDefinition`. Since 0.2.0. */
  readonly fields?: Readonly<Record<string, FieldValue>>;
  readonly note?: RichText;
  /** Where this topic leads: another map, or a web or mail address. Since 0.4.0. See ADR-0019. */
  readonly link?: TopicLink;
  /** A picture shown on the topic. Since 0.5.0. See ADR-0020. */
  readonly image?: TopicImage;
  /** Files attached to the topic, in the order they were added. Since 0.5.0. See ADR-0020. */
  readonly attachments?: readonly Attachment[];
  /** The project's files this topic documents. Since 0.9.0. See ADR-0035. */
  readonly sources?: readonly TopicSource[];
  readonly collapsed?: boolean;
  readonly rollup?: RollupPolicy;
  /**
   * Reserved in v0: validated, not executed. See ADR-0015.
   *
   * This topic references another topic's subtree rather than owning content,
   * which is how a concept lives in two places without the tree becoming a DAG.
   */
  readonly transclude?: Transclusion;
  /** Presentation only; carries no meaning. */
  readonly style?: Readonly<Record<string, unknown>>;
  readonly provenance?: Provenance;
  readonly ext?: Ext;
}

export interface Relation {
  readonly id: RelationId;
  readonly from: TopicId;
  readonly to: TopicId;
  /** Always present. 'relates-to' is an explicit choice, not an absence. */
  readonly label: string;
  readonly style?: Readonly<Record<string, unknown>>;
  readonly provenance?: Provenance;
  readonly ext?: Ext;
}

/**
 * A topic's link. `href` is a path to another map RELATIVE to the folder this
 * map is in - `Health.mapora`, `../Work/Plan.mmap` - or an `http`, `https`
 * or `mailto` address. Nothing else: see ADR-0019.
 */
export interface TopicLink {
  readonly href: string;
}

/**
 * A picture on a topic: a file in the map's `assets/`, named by the SHA-256 of
 * its bytes (64 lowercase hex digits). See ADR-0020.
 */
export interface TopicImage {
  readonly sha256: string;
  /** Decided from the file's first bytes when it was added. Never SVG, which can run script. */
  readonly type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  /** The size it is SHOWN at, in world units - so laying out never waits for it to decode. */
  readonly width: number;
  readonly height: number;
}

/** A file attached to a topic, kept in the map's `assets/` like a picture. See ADR-0020. */
export interface Attachment {
  /** As it was added, without any path: shown, and offered as the name of a copy. */
  readonly name: string;
  readonly sha256: string;
  /** The type it came with - shown, never used to decide how to open it. */
  readonly type: string;
  /** In bytes. */
  readonly size: number;
}

/**
 * A file a topic was written from, and what it held when the topic was last
 * checked against it. Whether it has changed since is DERIVED, by reading the
 * file again, and never stored. Since 0.9.0. See ADR-0035.
 */
export interface TopicSource {
  /**
   * From the project's folder, with forward slashes: `packages/core/src/apply.ts`.
   * Never a drive, a root or `..`. A name, not a link: nothing opens it.
   */
  readonly path: string;
  /** The SHA-256 of its contents then, line endings aside, in lowercase hex. */
  readonly sha256: string;
  readonly checkedAt: Instant;
}

export interface Tag {
  readonly label: string;
  readonly group?: string;
  readonly ext?: Ext;
}

/** The calendar period a habit's goal is counted over. Weeks run Monday to Sunday. */
export type HabitPeriod = 'day' | 'week' | 'month' | 'year';

/**
 * A kind of information topics can carry, defined once per map. Since 0.2.0.
 *
 * - `counter`: a whole number, counted up and down.
 * - `habit`: the days it was done. The streak is DERIVED from them and never
 *   stored, the way docs/11 keeps derived values out of authored ones.
 *
 * - `time`: minutes spent, logged by day (since 0.8.0). What a period adds up
 *   to, and whether it met the goal, are derived.
 *
 * A habit's goal is `times` a `per` (since 0.3.0): 8 a day, 3 a week, 2 a
 * month. A day's goal counts its ticks; a week's, month's or year's counts the
 * days ticked in it. With neither, once a day. `perWeek` is how 0.2.0 said
 * "`times` a week" - still read, never written, and never beside them.
 *
 * A time field's goal is `minutes` a `per`: 300 a week is five hours a week.
 * Without `minutes` it has no goal; without `per` it counts by the week.
 */
export type FieldDefinition =
  | { readonly label: string; readonly kind: 'counter'; readonly ext?: Ext }
  | {
      readonly label: string;
      readonly kind: 'habit';
      readonly times?: number;
      readonly per?: HabitPeriod;
      /** 0.2.0's spelling of `times` a week. */
      readonly perWeek?: 1 | 2 | 3 | 4 | 5 | 6;
      readonly ext?: Ext;
    }
  | {
      readonly label: string;
      readonly kind: 'time';
      /** The goal, in whole minutes a `per`. */
      readonly minutes?: number;
      readonly per?: HabitPeriod;
      readonly ext?: Ext;
    };

/**
 * A topic's value for one field: a count; the days a habit was ticked -
 * ascending, a day repeated once for each tick (since 0.3.0; before, once);
 * or a time field's minutes by day, every one more than 0, and the instant a
 * timer was started if one is running (since 0.8.0).
 */
export type FieldValue =
  | { readonly count: number }
  | { readonly done: readonly PlainDate[] }
  | {
      readonly logged: Readonly<Record<string, number>>;
      readonly running?: Instant;
    };

export interface MarkerLegendEntry {
  readonly label: string;
  readonly icon?: string;
  readonly implies?: TaskFields;
}

export interface Legend {
  readonly markers?: Readonly<Record<string, MarkerLegendEntry>>;
  /** Completion label vocabulary. Reserved in v0; derived in M2. */
  readonly labels?: readonly string[];
  readonly ext?: Ext;
}

/**
 * Task fields a proposal sets - a value - or clears - null. Only what an agent
 * can ask for: dates, progress and priority.
 */
export interface ProposedTask {
  readonly start?: PlainDate | null;
  readonly due?: PlainDate | null;
  readonly progress?: number | null;
  readonly priority?: 1 | 2 | 3 | 4 | 5 | null;
}

/** A topic a proposal adds, with what it holds. Its id is minted when proposed. */
export interface ProposedTopic {
  readonly id: TopicId;
  readonly text: string;
  readonly type?: TopicType;
  /** Plain text or Markdown. */
  readonly note?: string;
  readonly task?: ProposedTask;
  /** Since 0.9.0. */
  readonly sources?: readonly TopicSource[];
  /** To another map, never an address. Since 0.11.0. */
  readonly link?: TopicLink;
  readonly children?: readonly ProposedTopic[];
}

/**
 * One change a proposal asks for - what the agent asked, not the edits it
 * would make. It is turned into edits when it is accepted, against the map as
 * it is then: that is how a proposal follows a map that has moved on.
 *
 * - `add`: a branch, under `parent` - at `index` among its subtopics, or last.
 * - `update`: a topic's name, type, note, task fields, sources or link to a map; null clears.
 * - `move`: a topic, with all under it, under `parent`.
 * - `delete`: a topic and all under it.
 * - `link`: a labelled relation.
 */
export type ProposedChange =
  | {
      readonly kind: 'add';
      readonly parent: TopicId;
      readonly index?: number;
      readonly topic: ProposedTopic;
    }
  | {
      readonly kind: 'update';
      readonly id: TopicId;
      readonly text?: string;
      readonly type?: TopicType;
      readonly note?: string | null;
      readonly task?: ProposedTask;
      /** All of the topic's sources, in place of those it had; null clears them. Since 0.9.0. */
      readonly sources?: readonly TopicSource[] | null;
      /** To another map, never an address; null takes any link off. Since 0.11.0. */
      readonly link?: TopicLink | null;
    }
  | {
      readonly kind: 'move';
      readonly id: TopicId;
      readonly parent: TopicId;
      readonly index?: number;
    }
  | { readonly kind: 'delete'; readonly id: TopicId }
  | {
      readonly kind: 'link';
      readonly id: RelationId;
      readonly from: TopicId;
      readonly to: TopicId;
      readonly label: string;
    };

/** How a part was settled: accepted or rejected by a person, or withdrawn by its agent. */
export type ProposalOutcome = 'accepted' | 'rejected' | 'withdrawn';

/** One part of a proposal - a branch, a topic's change, a link - accepted or rejected alone. */
export interface ProposalPart {
  readonly change: ProposedChange;
  /** Absent while it waits. */
  readonly outcome?: ProposalOutcome;
  readonly settledBy?: ActorRef;
  readonly settledAt?: Instant;
}

/**
 * Changes an agent asked for, held for a person to accept or reject - an
 * agent started to suggest rather than write (docs/05). Since 0.6.0. See
 * ADR-0026. Who made it is stamped from the agent's identity, never from
 * what it sent, like a topic's provenance.
 */
export interface Proposal {
  readonly by: ActorRef;
  readonly at: Instant;
  readonly session?: string;
  readonly parts: readonly ProposalPart[];
}

/**
 * What was there before a direct change: enough to put it back. Taken from
 * the map when the change is made, never from what the agent sent. Which
 * members there are follows the change's kind.
 */
export interface WrittenBefore {
  // `update`: each thing it changed, as it was. Null: there was none.
  readonly text?: RichText;
  readonly type?: TopicType;
  readonly note?: RichText | null;
  readonly task?: TaskFields | null;
  readonly sources?: readonly TopicSource[] | null;
  readonly link?: TopicLink | null;
  // `move` and `delete`: where it was.
  readonly parent?: TopicId;
  readonly index?: number;
  /** Its ancestors, nearest first: where it goes if its parent is gone. */
  readonly parentPath?: readonly TopicId[];
  // `delete`: everything that went.
  readonly topics?: readonly Topic[];
  readonly relations?: readonly Relation[];
  /** Topics that were waiting for one that went, and all each waited for. */
  readonly blockedBy?: readonly {
    readonly id: TopicId;
    readonly ids: readonly TopicId[];
  }[];
}

export type WrittenOutcome = 'kept' | 'undone';

/** One change an agent made directly, looked at and settled on its own. */
export interface WrittenPart {
  readonly change: ProposedChange;
  /** Absent for what an undo needs nothing for, and once settled. */
  readonly before?: WrittenBefore;
  /** Absent until a person has looked. */
  readonly outcome?: WrittenOutcome;
  readonly settledBy?: ActorRef;
  readonly settledAt?: Instant;
}

/**
 * One write an agent made straight into the map, where its person allows
 * that, for the person to review afterwards. Since 0.10.0. See ADR-0036. Its
 * id is a proposal's: the same request, held or made as the person decided.
 */
export interface Written {
  readonly by: ActorRef;
  readonly at: Instant;
  readonly session?: string;
  readonly parts: readonly WrittenPart[];
}

/**
 * Which topics to show. Within a kind, any of the values matches; across
 * kinds, all must. A kind left out matches everything. See ADR-0028.
 */
export interface TopicFilter {
  readonly tags?: readonly TagId[];
  readonly markers?: readonly MarkerId[];
  readonly types?: readonly TopicType[];
  readonly priorities?: readonly (1 | 2 | 3 | 4 | 5)[];
  /** `open`: not yet 100% done. `done`: 100% done. Rolled-up progress counts. */
  readonly progress?: 'open' | 'done';
  /** `overdue`: due before today and not done. `week`: due in the next seven days and not done. */
  readonly due?: 'overdue' | 'week';
  /**
   * `behind`: a time field short of its goal so far this period. `running`:
   * a timer running. Since 0.8.0.
   */
  readonly time?: 'behind' | 'running';
  /** Show what is under a match too, not only the match and the way to it. */
  readonly withSubtopics?: boolean;
}

/** A filter saved by name, to show again with one choice. Since 0.7.0. See ADR-0028. */
export interface SavedView {
  readonly name: string;
  readonly filter: TopicFilter;
  /** Roll-ups count only what the filter shows, not the whole branch. */
  readonly rollupShown?: boolean;
}

/** A reference only. Never a credential, never a token. See ADR-0010. */
export interface BindingRef {
  readonly ref: string;
  readonly label?: string;
}

export interface MaporaDocument {
  readonly formatVersion: string;
  readonly id: DocumentId;
  readonly root: TopicId;
  /** Sorted ascending by id. The tree is derived from parent + order. */
  readonly topics: readonly Topic[];
  readonly relations?: readonly Relation[];
  readonly tags?: Readonly<Record<string, Tag>>;
  readonly legend?: Legend;
  /** Counters, habits and time topics can carry. Since 0.2.0; time since 0.8.0. */
  readonly fields?: Readonly<Record<string, FieldDefinition>>;
  /** Agents' proposals, by id. Since 0.6.0. See ADR-0026. */
  readonly proposals?: Readonly<Record<string, Proposal>>;
  /** What agents changed directly, by id, until a person has reviewed it. Since 0.10.0. See ADR-0036. */
  readonly written?: Readonly<Record<string, Written>>;
  /** Saved filters, by id. Since 0.7.0. See ADR-0028. */
  readonly views?: Readonly<Record<string, SavedView>>;
  /** Reserved in v0: validated, not executed. See ADR-0009. */
  readonly rules?: readonly Readonly<Record<string, unknown>>[];
  readonly bindingRefs?: readonly BindingRef[];
  readonly ext?: Ext;
}

/**
 * Canonical key order. Part of the format spec, not a serialiser detail:
 * determinism is what makes git diffs readable and what lets CI assert
 * `project(crdt_state) === document.json`. See docs/03-file-format.md.
 *
 * Keys absent from a value are omitted. Keys present but not listed here are a
 * bug - the serialiser throws rather than guessing an order.
 */
export const DOCUMENT_KEY_ORDER = [
  'formatVersion',
  'id',
  'root',
  'topics',
  'relations',
  'tags',
  'legend',
  'fields',
  'proposals',
  'written',
  'views',
  'rules',
  'bindingRefs',
  'ext',
] as const;

export const TOPIC_KEY_ORDER = [
  'id',
  'parent',
  'order',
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

export const RELATION_KEY_ORDER = [
  'id',
  'from',
  'to',
  'label',
  'style',
  'provenance',
  'ext',
] as const;

export const TASK_KEY_ORDER = [
  'start',
  'due',
  'duration',
  'estimate',
  'progress',
  'owner',
  'priority',
  'blockedBy',
] as const;

export const PROVENANCE_KEY_ORDER = [
  'createdBy',
  'createdAt',
  'changedBy',
  'changedAt',
  'session',
] as const;

export const TEXT_RUN_KEY_ORDER = ['t', 'b', 'i', 's', 'code', 'href'] as const;

export const TAG_KEY_ORDER = ['label', 'group', 'ext'] as const;
export const LINK_KEY_ORDER = ['href'] as const;
export const IMAGE_KEY_ORDER = ['sha256', 'type', 'width', 'height'] as const;
export const ATTACHMENT_KEY_ORDER = ['name', 'sha256', 'type', 'size'] as const;
export const SOURCE_KEY_ORDER = ['path', 'sha256', 'checkedAt'] as const;
export const FIELD_KEY_ORDER = [
  'label',
  'kind',
  'times',
  'minutes',
  'per',
  'perWeek',
  'ext',
] as const;
export const FIELD_VALUE_KEY_ORDER = ['count', 'done', 'logged', 'running'] as const;
export const LEGEND_KEY_ORDER = ['markers', 'labels', 'ext'] as const;
export const MARKER_ENTRY_KEY_ORDER = ['label', 'icon', 'implies'] as const;
export const BINDING_REF_KEY_ORDER = ['ref', 'label'] as const;
export const PROPOSAL_KEY_ORDER = ['by', 'at', 'session', 'parts'] as const;
export const PROPOSAL_PART_KEY_ORDER = [
  'change',
  'outcome',
  'settledBy',
  'settledAt',
] as const;
export const WRITTEN_PART_KEY_ORDER = [
  'change',
  'before',
  'outcome',
  'settledBy',
  'settledAt',
] as const;
export const WRITTEN_BEFORE_KEY_ORDER = [
  'text',
  'type',
  'note',
  'task',
  'sources',
  'link',
  'parent',
  'index',
  'parentPath',
  'topics',
  'relations',
  'blockedBy',
] as const;
export const PROPOSED_CHANGE_KEY_ORDER = [
  'kind',
  'id',
  'parent',
  'index',
  'from',
  'to',
  'label',
  'text',
  'type',
  'note',
  'task',
  'sources',
  'link',
  'topic',
] as const;
export const PROPOSED_TOPIC_KEY_ORDER = [
  'id',
  'text',
  'type',
  'note',
  'task',
  'sources',
  'link',
  'children',
] as const;
export const PROPOSED_TASK_KEY_ORDER = ['start', 'due', 'progress', 'priority'] as const;
export const VIEW_KEY_ORDER = ['name', 'filter', 'rollupShown'] as const;
export const FILTER_KEY_ORDER = [
  'tags',
  'markers',
  'types',
  'priorities',
  'progress',
  'due',
  'time',
  'withSubtopics',
] as const;
