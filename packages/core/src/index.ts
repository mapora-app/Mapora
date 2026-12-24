/**
 * @mapora/core - the document engine.
 *
 * PURE. No fs, no fetch, no DOM, no CRDT, no clock, no RNG. Time, identity and
 * randomness arrive as explicit parameters. Enforced by dependency-cruiser, by
 * `lib: ["ES2023"]` with `types: []` in this package's tsconfig, and by
 * scripts/check-core-purity.mjs.
 *
 * The model exposes NO SETTERS. Every change goes through `apply`, which is why
 * undo, provenance, collaboration, agent writes and audit are one mechanism
 * rather than five features. See docs/01-architecture.md.
 */
export {
  deriveAliases,
  documentIdFromBytes,
  encodeIdBody,
  idBody,
  isDocumentId,
  isProposalId,
  isRelationId,
  isTopicId,
  proposalIdFromBytes,
  relationIdFromBytes,
  resolveAlias,
  topicIdFromBytes,
  type IdPrefix,
} from './identity.ts';

export { parseDocument, serialiseDocument } from './serialise.ts';

export { MAX_SIBLINGS, orderKeyAt } from './order.ts';

export { syntheticDocument, type SyntheticOptions } from './synthetic.ts';

export { findViolations, isValid, type Violation } from './invariants.ts';

export {
  isContainerName,
  linkKind,
  proposedLinkProblem,
  relativeMapLink,
  resolveMapLink,
  type LinkKind,
} from './links.ts';

export { hasInvisible, revealInvisible, shownAs, withoutInvisible } from './invisible.ts';

export {
  ganttRange,
  ganttRows,
  isLate,
  taskSpan,
  type DaySpan,
  type GanttRow,
} from './gantt.ts';

export {
  ASSET_SCHEME,
  IMAGE_TYPES,
  MAX_IMAGE_SIDE,
  assetHref,
  assetOf,
  attachmentProblem,
  filesOf,
  noteFiles,
  imageProblem,
  isFileName,
} from './topic-files.ts';

export {
  countsTicks,
  dayFromNumber,
  dayNumber,
  habitGoal,
  habitStreak,
  periodStart,
  type HabitGoal,
  type Streak,
} from './habits.ts';

export {
  addMinutes,
  daysFrom,
  elapsedMinutes,
  formatMinutes,
  minutesBetween,
  minutesOn,
  parseMinutes,
  periodSoFar,
  timeGoal,
  timeSummary,
  withDayMinutes,
  type TimeGoal,
  type TimeLog,
  type TimeSummary,
} from './time.ts';

export { diffToEffects, nodeDataOf, type Effect, type NodeData } from './effects.ts';

export {
  MAX_LINK_LABEL,
  MAX_PROPOSED_TEXT,
  MAX_PROPOSED_TOPICS,
  SETTLED_KEPT_DAYS,
  changeProblem,
  createdBy,
  isPerson,
  pendingParts,
  planChange,
  referencedBy,
  type PartRef,
  type PendingPart,
  type PlannedChange,
  type PlanningView,
} from './proposals.ts';

export {
  rollups,
  shownProgress,
  type EffectivePolicy,
  type Rollup,
  type RollupOptions,
} from './rollup.ts';
export {
  agenda,
  type Agenda,
  type AgendaHabit,
  type AgendaOptions,
  type AgendaTask,
  type AgendaTime,
} from './agenda.ts';
export { filters, matches, shownBy, type FilterContext } from './filter.ts';

export {
  apply,
  type Adjustment,
  type ApplyOk,
  type ApplyOptions,
  type ApplyResult,
  type OpContext,
  type OpError,
  type OpErrorCode,
  type Operation,
  type RelationPatch,
  type TopicPatch,
} from './operations.ts';

export {
  emptyHistory,
  record,
  redoDepth,
  redoLast,
  undoDepth,
  undoLast,
  undoSession,
  type History,
  type EntryKind,
  type HistoryEntry,
  type SkippedOperation,
  type UndoOk,
  type UndoResult,
} from './history.ts';

export type {
  ActorRef,
  Alias,
  Attachment,
  TopicSource,
  Written,
  WrittenBefore,
  WrittenOutcome,
  WrittenPart,
  BindingRef,
  MaporaDocument,
  DocumentId,
  Duration,
  Ext,
  FieldDefinition,
  FieldId,
  FieldValue,
  FractionalIndex,
  HabitPeriod,
  Instant,
  Legend,
  MarkerId,
  MarkerLegendEntry,
  PlainDate,
  Proposal,
  ProposalId,
  ProposalOutcome,
  ProposalPart,
  ProposedChange,
  ProposedTask,
  ProposedTopic,
  Provenance,
  Relation,
  SavedView,
  TopicFilter,
  RelationId,
  RichText,
  RollupPolicy,
  Tag,
  TagId,
  TaskFields,
  TextRun,
  Topic,
  TopicId,
  TopicImage,
  TopicLink,
  TopicType,
  Transclusion,
} from '@mapora/schema';

export { MAX_SOURCES, sourcePathProblem, sourcesProblem } from './sources.ts';
export {
  foldForSearch,
  searchTopics,
  type SearchHit,
  type SearchResult,
} from './search.ts';
export {
  MAX_WRITTEN,
  planUndo,
  undoViewOf,
  unreviewed,
  writtenTopic,
  type PlannedUndo,
  type UndoView,
  type WrittenEntry,
} from './written.ts';
