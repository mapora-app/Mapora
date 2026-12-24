/**
 * The operations `apply` takes, as types alone - apart from `operations.ts`
 * so that what plans operations (`proposals.ts`) can name them without
 * importing the module that applies them, which imports it.
 */
import type {
  SavedView,
  Attachment,
  Ext,
  FieldDefinition,
  FieldId,
  FieldValue,
  MarkerId,
  MarkerLegendEntry,
  Proposal,
  ProposalId,
  ProposalOutcome,
  ProposedChange,
  Relation,
  RelationId,
  RichText,
  RollupPolicy,
  Tag,
  TagId,
  TaskFields,
  Topic,
  TopicId,
  TopicImage,
  TopicLink,
  TopicSource,
  Written,
  WrittenOutcome,
  TopicType,
} from '@mapora/schema';

/** The fields a patch may touch. Structure and identity are not among them. */
export interface TopicPatch {
  readonly text?: RichText;
  readonly type?: TopicType;
  readonly task?: TaskFields | undefined;
  /** `undefined` removes the field, as for the note. */
  readonly tags?: readonly TagId[] | undefined;
  readonly markers?: readonly MarkerId[] | undefined;
  readonly fields?: Readonly<Record<string, FieldValue>> | undefined;
  readonly note?: RichText | undefined;
  readonly link?: TopicLink | undefined;
  /** `undefined` removes it - from the topic, not from the map's folder. See ADR-0020. */
  readonly image?: TopicImage | undefined;
  readonly attachments?: readonly Attachment[] | undefined;
  readonly sources?: readonly TopicSource[] | undefined;
  /** `undefined` expands: the field is removed, not written as false. */
  readonly collapsed?: boolean | undefined;
  readonly rollup?: RollupPolicy;
  readonly style?: Readonly<Record<string, unknown>> | undefined;
  readonly ext?: Ext | undefined;
}

export interface RelationPatch {
  /** Either end, moved to another topic - dragging a link's end on the map. */
  readonly from?: TopicId;
  readonly to?: TopicId;
  readonly label?: string;
  readonly style?: Readonly<Record<string, unknown>> | undefined;
  readonly ext?: Ext | undefined;
}

export type Operation =
  | {
      readonly op: 'createTopic';
      readonly id: TopicId;
      readonly parent: TopicId;
      readonly index: number;
      readonly patch?: TopicPatch;
    }
  | { readonly op: 'deleteSubtree'; readonly id: TopicId }
  | {
      readonly op: 'restoreSubtree';
      /** The removed topics, exactly as they were. */
      readonly topics: readonly Topic[];
      readonly relations: readonly Relation[];
      /** `blockedBy` arrays stripped from survivors, to put back. */
      readonly blockedBy: readonly {
        readonly id: TopicId;
        readonly ids: readonly TopicId[];
      }[];
      /**
       * The subtree root's ancestors at removal time, nearest first. If its
       * parent is gone, the first survivor in this path takes it instead.
       */
      readonly parentPath: readonly TopicId[];
      readonly index: number;
    }
  | {
      readonly op: 'moveTopic';
      readonly id: TopicId;
      readonly parent: TopicId;
      readonly index: number;
      /** Fallback chain if `parent` has since been deleted. */
      readonly parentPath?: readonly TopicId[];
    }
  | { readonly op: 'patchTopic'; readonly id: TopicId; readonly patch: TopicPatch }
  | {
      readonly op: 'addRelation';
      readonly relation: Relation;
    }
  | { readonly op: 'removeRelation'; readonly id: RelationId }
  | {
      readonly op: 'patchRelation';
      readonly id: RelationId;
      readonly patch: RelationPatch;
    }
  /**
   * Define a tag - or, with `tag: undefined`, remove its definition. The
   * vocabulary topics pick their tags from; a new map has none until one is
   * defined. Removing a tag a topic still carries is refused.
   */
  | { readonly op: 'defineTag'; readonly id: TagId; readonly tag: Tag | undefined }
  /** The same for a marker in the legend. Removing one in use is refused too. */
  | {
      readonly op: 'defineMarker';
      readonly id: MarkerId;
      readonly marker: MarkerLegendEntry | undefined;
    }
  /**
   * Define a counter or habit the map's topics can carry, or remove one with
   * `undefined`. Defining the first one stamps the document with the format
   * version that has fields; undo takes the field back but not the stamp -
   * a newer version still reads the older content, and a version that went
   * backwards would be a lie about what had been written.
   */
  | {
      readonly op: 'defineField';
      readonly id: FieldId;
      readonly field: FieldDefinition | undefined;
    }
  /**
   * Hold `changes` as a proposal, one part each, for a person to accept or
   * reject (ADR-0026). Who proposed it, and when, come from the context.
   * The proposer's proposals settled long ago leave the map with it.
   */
  | {
      readonly op: 'propose';
      readonly id: ProposalId;
      readonly changes: readonly ProposedChange[];
    }
  /**
   * Settle parts of a proposal. Accepted, each part's change is planned
   * against the map as it is now and made, in the proposal's order - by a
   * person only, never the agent that proposed it. Rejected, nothing changes
   * but the part. Withdrawn - by its agent only - the same.
   */
  | {
      readonly op: 'settle';
      readonly id: ProposalId;
      readonly parts: readonly number[];
      readonly outcome: ProposalOutcome;
    }
  /** A proposal put back exactly as it was, or removed: what undoing the two above does. */
  | {
      readonly op: 'setProposal';
      readonly id: ProposalId;
      readonly proposal: Proposal | undefined;
    }
  /**
   * Make `changes` now, as an agent whose person lets it write directly, and
   * record them with what they replaced, for the person to review
   * (ADR-0036). What was there before is taken from the map here.
   */
  | {
      readonly op: 'write';
      readonly id: ProposalId;
      readonly changes: readonly ProposedChange[];
    }
  /**
   * Settle direct changes. Kept - by a person only - they stop being shown.
   * Undone - by a person, or the agent that made them - each is taken back as
   * far as it still stands. With `whatCanBe`, one that cannot be is left
   * waiting; without it, that refuses the whole operation.
   */
  | {
      readonly op: 'review';
      readonly refs: readonly {
        readonly id: ProposalId;
        readonly parts: readonly number[];
      }[];
      readonly outcome: WrittenOutcome;
      readonly whatCanBe?: boolean;
    }
  /** A record put back exactly as it was, or removed: what undoing the two above does. */
  | {
      readonly op: 'setWritten';
      readonly id: ProposalId;
      readonly written: Written | undefined;
    }
  /** Save a filter by name - or, with `undefined`, forget one. Since 0.7.0. */
  | {
      readonly op: 'defineView';
      readonly id: string;
      readonly view: SavedView | undefined;
    };
