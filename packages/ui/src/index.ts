/**
 * @mapora/ui - the interactive map, independent of how it is hosted.
 *
 * AGPL-3.0, like `render`: this is the application, not the interop surface.
 * See docs/06-licensing.md.
 *
 * The layer the architecture always planned - `render <- ui <- apps` - created
 * at the moment it earned its keep, which was the second host rather than the
 * first. See docs/01-architecture.md.
 */
/** Re-exported so a host can offer the routing choice without reaching past ui. */
export type { EdgeRouting } from '@mapora/render';

export {
  MapView,
  type MapViewHost,
  type MapViewOptions,
  type Duality,
  type MapViewStatus,
} from './map-view.ts';

export {
  bindViewControls,
  blankMap,
  noticeBar,
  randomRelationId,
  randomTopicId,
  statusHtml,
  type ViewControls,
} from './host.ts';

export { Toolbar } from './toolbar.ts';

export {
  MapCommands,
  commandForKey,
  type Command,
  type CommandId,
  type CommandParts,
  type KeyPress,
} from './commands.ts';

export { ContextMenu } from './context-menu.ts';

export { ShortcutSheet, type ShortcutEntry, type ShortcutSection } from './shortcuts.ts';

export { readLinkedMap, type LinkedSource } from './linked-read.ts';

export { printDrawing } from './print.ts';

export { GanttView, type GanttHost, type GanttOptions } from './gantt-view.ts';

export { NotesPane, type NotesView } from './notes-pane.ts';

export { SuggestionsPane, type SuggestionsView } from './suggestions-pane.ts';
export { todayLocal } from './today.ts';
export { TodayPane, type TodayView } from './today-pane.ts';
export { FilterBar, type FilterView } from './filter-bar.ts';
export { arrivals } from './arrivals.ts';
export {
  acceptOperations,
  composeSuggested,
  rejectOperations,
  suggestedId,
  suggestionFor,
  suggestionsOf,
  type Suggestion,
  type Suggestions,
} from './suggestions.ts';

export {
  composeShown,
  isShownFromElsewhere,
  shownOrigin,
  type Expansion,
} from './expansion.ts';

export {
  VocabularyDialog,
  type VocabularySection,
  type VocabularyView,
} from './vocabulary-dialog.ts';

export { TopicPanel, type PanelView } from './topic-panel.ts';

export { FindBar, type FindView } from './find-bar.ts';

export { findTopics, foldForSearch, stepMatch, type FindMatch } from './find.ts';

export {
  MapSession,
  type MapSessionOptions,
  type NoticeKind,
  type PickSaveTarget,
  type SaveTarget,
  type SessionView,
} from './session.ts';

export {
  DEFAULT_LAYOUT,
  LAYOUTS,
  LAYOUT_LABELS,
  LAYOUT_ORDER,
  isLayoutName,
  type LayoutName,
} from './layouts.ts';
