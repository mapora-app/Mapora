/**
 * The interactive map: one canvas, one document, and everything that has to
 * happen when either changes.
 *
 * This was the dev harness's `main.ts` until the Tauri shell appeared and made
 * it the second host. The harness said so at the time - "when a second host
 * appears, the shared parts move out" - and the alternative was two copies of
 * the mutate-bridge-check-relayout-redraw sequence, which is precisely the
 * duplication constitution rule 5 exists to prevent. The bug that would follow
 * is predictable: fix a selection or undo defect in one host, ship the other
 * still broken.
 *
 * What stays OUT of here, deliberately:
 *
 * - File I/O. The host owns it, because the two hosts do it completely
 *   differently (node fs, Tauri commands) and neither belongs in a view.
 * - Id minting and the clock. Both are impure; `core` refuses them for the same
 *   reason, and this class takes them as ports so tests can be deterministic.
 * - Chrome: toolbars, menus, status bars. The view reports its state through
 *   `onStatus` and lets the host render it however it likes.
 */
import {
  apply,
  diffToEffects,
  emptyHistory,
  revealInvisible,
  serialiseDocument,
  record,
  linkKind,
  redoDepth,
  redoLast,
  undoDepth,
  undoLast,
  unreviewed,
  type ActorRef,
  type MaporaDocument,
  type History,
  type Instant,
  type OpContext,
  type Operation,
  type Relation,
  type RelationId,
  type Topic,
  type TopicId,
  type TopicImage,
} from '@mapora/core';
import type { CrdtDocument } from '@mapora/crdt';
import type { Layout, LayoutNode, Measure } from '@mapora/layout';
import {
  DARK_THEME,
  LIGHT_THEME,
  decoratedMeasure,
  drawMap,
  fitTo,
  indexOf,
  HANDLE_RADIUS_PX,
  attachmentBadgeOf,
  linkBadgeOf,
  mapToSvg,
  PRINT_THEME,
  pan,
  showHereBadgeOf,
  relationAt,
  relationHandles,
  relationLabelPlate,
  relationPath,
  screenToWorld,
  collapseBadgeOf,
  textBoxOf,
  worldToScreen,
  zoomAt,
  type DrawStats,
  type EdgeRouting,
  type PrintedImage,
  type PrintedMap,
  type RelationHit,
  type Point,
  type SpatialIndex,
  type TextMeasurer,
  type Theme,
  type Viewport,
} from '@mapora/render';
import { dropPlan, type DropPlan } from './drop.ts';
import {
  attachFiles,
  attachedPatch,
  type AttachMode,
  type DecodeSize,
  type GivenFile,
  type TopicFiles,
  givenFrom,
} from './attach.ts';
import { shownSize, sizeNameOf, type ImageSize } from './file-kinds.ts';
import { IdleTask } from './idle.ts';
import {
  branchOf,
  branchToText,
  pasteOperations,
  textToOutline,
  type Branch,
} from './clipboard.ts';
import { InlineEditor, type EditorPlacement } from './inline-editor.ts';
import { relabel, relink, resizePicture } from './topic-edits.ts';
import { todayLocal } from './today.ts';
import { neighbour, type Direction } from './navigate.ts';
import { selectionAfterDelete, shiftAmongSiblings } from './siblings.ts';
import {
  composeShown,
  isShownFromElsewhere,
  shownOrigin,
  type Expansion,
} from './expansion.ts';
import {
  composeSuggested,
  suggestedOrigin,
  suggestionsOf,
  type Suggestions,
} from './suggestions.ts';
import {
  filters,
  periodSoFar,
  rollups as rollupsOf,
  shownBy,
  type EffectivePolicy,
  type FieldId,
  type PlainDate,
  type Rollup,
  type TopicFilter,
} from '@mapora/core';

/**
 * The time rolled up under a branch, drawn as a field chip of its own - "Σ
 * 7h20 wk" - in the drawn map only: a field no map can define, as an id
 * cannot start with "~", and never saved, copied or merged (ADR-0031).
 */
const ROLLED_TIME = '~time' as FieldId;

/** The week so far: the window time is rolled up over. */
const thisWeek = (): { readonly from: PlainDate; readonly to: PlainDate } =>
  periodSoFar(todayLocal(), 'week');
import { canvasTextMeasurer } from './measure.ts';
import { DEFAULT_LAYOUT, LAYOUTS, type LayoutName } from './layouts.ts';

/** The impure things a view needs and `core` will not provide. */
export interface MapViewHost {
  readonly actor: ActorRef;
  /** A fresh topic id. Impure, so it comes from the host. */
  mintId(): TopicId;
  /** A fresh relation id, likewise. */
  mintRelationId(): RelationId;
  /** The wall clock. Impure, same reason. */
  now(): Instant;
}

const ARROWS: Readonly<Record<string, Direction>> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

/** Pixels of pointer travel before a press on a topic becomes a drag. */
const DRAG_THRESHOLD = 4;

/**
 * Whether `project(crdt_state) === document.json` - see ADR-0003 and gate 6.
 *
 * `checking` between an edit and the idle-time check that answers it. Never
 * shown as `ok` meanwhile: an earlier indicator read "ok" for a state nobody
 * had checked, and an indicator that can do that verifies nothing.
 */
export type Duality = 'ok' | 'broken' | 'checking';

export interface MapViewStatus {
  readonly topics: number;
  readonly selected: TopicId | undefined;
  readonly layoutName: LayoutName;
  readonly routing: EdgeRouting;
  readonly layoutMs: number;
  readonly drawMs: number;
  readonly duality: Duality;
  readonly draw: DrawStats;
  /** Set when the last operation was refused, so a host can show it. */
  readonly rejected: { readonly code: string; readonly message: string } | undefined;
  /** Edited since the last `markSaved()`. */
  readonly dirty: boolean;
  /** A relation selected instead of a topic - clicked on its line or label. */
  readonly selectedRelation: RelationId | undefined;
  /**
   * The selection is a topic shown from a linked map - here to read, not to
   * change. Every command that edits is off for it.
   */
  readonly selectedElsewhere: boolean;
  /** A relation is being made: the next topic chosen is its other end. */
  readonly linking: boolean;
  /** Whether Undo and Redo would do anything - for a toolbar's buttons. */
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** Agents' proposals' parts waiting for a person. ADR-0026. */
  readonly suggestions: number;
  /** Agents' direct changes nobody has looked at yet. ADR-0036. */
  readonly written: number;
  /** A filter is on: how many topics it shows, of how many. ADR-0028. */
  readonly filtered: { readonly shown: number; readonly total: number } | undefined;
}

export interface MapViewOptions {
  readonly canvas: HTMLCanvasElement;
  readonly host: MapViewHost;
  readonly document: MaporaDocument;
  readonly crdt: CrdtDocument;
  readonly layout?: LayoutName;
  /** How branches are drawn. Default `straight`. */
  readonly routing?: EdgeRouting;
  /** Omit to follow the OS setting. */
  readonly theme?: Theme;
  readonly onStatus?: (status: MapViewStatus) => void;
  /** Another writer's save taken in - an agent, a sync, another window: the map before and after. */
  readonly onAbsorbed?: (before: MaporaDocument, after: MaporaDocument) => void;
  /** Fires after any accepted change, for autosave or a dirty marker. */
  readonly onChange?: (document: MaporaDocument) => void;
  /**
   * A topic's link was followed - a click on its mark, Ctrl+Enter, or Open.
   * Where it leads is the host's to resolve: only it knows where this map is.
   */
  readonly onFollowLink?: (href: string, from: TopicId, focus?: TopicId) => void;
  /**
   * Read the map a link leads to, for showing it in place - read only: no
   * recovery, no merge state, nothing written. `undefined` when it cannot be
   * read, the host having said why.
   */
  readonly loadLinked?: (
    href: string,
    from: TopicId,
  ) => Promise<MaporaDocument | undefined>;
  /** Where the map keeps its pictures and attachments - the session. Without it, topics take no files. */
  readonly files?: TopicFiles;
  /** A click on a topic's paperclip: show its attachments. */
  readonly onAttachments?: (id: TopicId) => void;
  /** Said when files given to a topic were not all taken. */
  readonly onRefused?: (reasons: readonly string[]) => void;
}

/** A picture's own size, decoded in the browser - which also refuses what is not a picture. */
const decodeSize: DecodeSize = async (bytes, type) => {
  const bitmap = await createImageBitmap(
    new Blob([bytes as Uint8Array<ArrayBuffer>], { type }),
  );
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
};

/** The bytes as a `data:` URL - how a printout carries a picture. */
function dataUrlOf(bytes: Uint8Array, type: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () =>
      reject(reader.error ?? new Error('the picture could not be read'));
    reader.readAsDataURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  });
}

/** How sharp a picture is decoded, as a multiple of the size it is shown at - enough to zoom in on. */
const PICTURE_DETAIL = 3;

export class MapView {
  readonly #canvas: HTMLCanvasElement;
  readonly #context: CanvasRenderingContext2D;
  readonly #host: MapViewHost;
  readonly #onStatus: ((status: MapViewStatus) => void) | undefined;
  readonly #onChange: ((document: MaporaDocument) => void) | undefined;
  readonly #onAbsorbed:
    ((before: MaporaDocument, after: MaporaDocument) => void) | undefined;
  readonly #onFollowLink:
    ((href: string, from: TopicId, focus?: TopicId) => void) | undefined;
  readonly #loadLinked:
    ((href: string, from: TopicId) => Promise<MaporaDocument | undefined>) | undefined;
  /**
   * Linked maps shown in place, by the topic that links to each - and the
   * map as SHOWN: the document with them grafted in. Laid out, drawn and hit
   * tested; never edited, saved or merged - that is `#document`. See
   * `expansion.ts`.
   */
  readonly #expansions = new Map<TopicId, Expansion>();
  readonly #files: TopicFiles | undefined;
  readonly #onAttachments: ((id: TopicId) => void) | undefined;
  readonly #onRefused: ((reasons: readonly string[]) => void) | undefined;
  /** Pictures decoded for drawing, by file name - or why there is none (yet). */
  readonly #pictures = new Map<string, ImageBitmap | 'loading' | 'missing'>();
  /** How many times `open` has put a map here. */
  #openCount = 0;
  /** Shown topics folded or unfolded here: a view's choice, not an edit. */
  readonly #shownFolds = new Set<string>();
  /**
   * The map's waiting suggestions, for the document they were read from -
   * and drawn into `#shown`: topics an agent proposed, where they would go.
   */
  #suggestions: { readonly of: MaporaDocument; readonly value: Suggestions } | undefined;
  #written:
    { readonly of: MaporaDocument['written']; readonly count: number } | undefined;
  /**
   * The map as it is drawn, in three steps (`#compose`): `#composed`, with
   * proposed topics and linked maps in - what copying reads; `#shown`, what
   * the filter leaves - what the keys move through; `#drawn`, that with
   * roll-ups put where progress is drawn - only laid out and drawn, so a
   * rolled-up figure is never copied, saved or merged as if set by hand.
   */
  #composed!: MaporaDocument;
  #shown!: MaporaDocument;
  #drawn!: MaporaDocument;
  /** Topics whose drawn progress is rolled up, and the roll-ups drawn. */
  #rolledUp = new Set<TopicId>();
  #displayed: ReturnType<typeof rollupsOf> | undefined;
  /** The map's own roll-ups, for the document and the week they were worked out for. */
  #rollups:
    | {
        readonly of: MaporaDocument;
        readonly week: string;
        readonly value: ReturnType<typeof rollupsOf>;
      }
    | undefined;
  /**
   * The filter in force. `base`: the topics there when it was set - any
   * made since stay in view, as does one gone to on purpose (`keep`), so
   * a new topic never vanishes under the hand that made it.
   */
  #filter:
    | {
        readonly filter: TopicFilter;
        readonly rollupShown: boolean;
        readonly base: ReadonlySet<TopicId>;
        readonly keep: Set<TopicId>;
      }
    | undefined;
  readonly #fixedTheme: Theme | undefined;
  readonly #abort = new AbortController();
  readonly #observer: ResizeObserver;
  readonly #darkQuery: MediaQueryList;

  #document: MaporaDocument;
  #crdt: CrdtDocument;
  #layoutName: LayoutName;
  #routing: EdgeRouting;
  #layout: Layout;
  #index: SpatialIndex;
  #labels: Map<TopicId, string>;
  /** Topics with at least one subtopic, folded or not - so Fold greys out on a leaf. */
  #parents: ReadonlySet<TopicId>;
  #history: History = emptyHistory;
  /**
   * Kept beside the history, not asked of it per status: a status goes out
   * on every repaint, a pan is sixty a second, and counting outstanding
   * edits walks the whole history.
   */
  #canUndo = false;
  #canRedo = false;
  #viewport: Viewport;
  #selected: TopicId | undefined = undefined;
  #fitted = false;
  #layoutMs = 0;
  #drawMs = 0;
  #duality: Duality = 'checking';
  /**
   * The duality check, at idle time rather than inside each edit. It compares
   * the whole CRDT with the whole document - 0.4-0.5 s at 10k topics, three
   * quarters of an edit there - and an edit does not need its answer: both
   * sides were already updated. Only the indicator does, and that can wait.
   */
  readonly #dualityCheck = new IdleTask(() => this.#checkDuality());
  #dirty = false;
  #rejected: { code: string; message: string } | undefined = undefined;
  #stats: DrawStats = {
    nodesDrawn: 0,
    nodesCulled: 0,
    edgesDrawn: 0,
    relationsDrawn: 0,
    detail: 'full',
  };

  readonly #editor: InlineEditor;
  /**
   * The last branch copied, with the text it put on the clipboard. A paste of
   * exactly that text uses the full branch - notes, tasks, tags - rather than
   * the plain outline the text alone could rebuild.
   */
  #copied: { readonly text: string; readonly branch: Branch } | undefined = undefined;
  /** Real fonts, measured once per label (ADR-0018). Sizes boxes AND draws. */
  readonly #text: TextMeasurer;
  readonly #measure: Measure;
  #editing: TopicId | undefined = undefined;
  /** A relation whose label is being edited, in the same editor. */
  #editingRelation: RelationId | undefined = undefined;
  /**
   * A relation selected in place of a topic. A topic selected since always
   * wins - see the top of `draw` - so no path that selects a topic, now or
   * later, has to remember to clear this.
   */
  #selectedRelation: RelationId | undefined = undefined;

  /**
   * Drag state.
   *
   * A press on a topic is AMBIGUOUS until the pointer moves: it could be a
   * click to select, or the start of a drag that reparents it. `#pressed`
   * records the candidate, and only travel past `DRAG_THRESHOLD` promotes it -
   * otherwise an unsteady hand turns every selection into a move.
   */
  #pressed: TopicId | undefined = undefined;
  #moving: TopicId | undefined = undefined;
  #dropTarget: TopicId | undefined = undefined;
  /** What dropping the dragged topic would do now - see `dropPlan`. */
  #dropPlan: DropPlan | undefined = undefined;

  /**
   * A selected relation's end, grabbed by its handle and being dragged to
   * another topic. `end` is the one moving; the other stays where it is.
   */
  #relinking: { readonly relation: RelationId; readonly end: 'from' | 'to' } | undefined =
    undefined;
  #relinkPointer: Point | undefined = undefined;

  /**
   * A relation being made from `from`; the next topic clicked - or reached
   * with the arrow keys and chosen with Enter - is its other end. `done`
   * settles the promise `beginLink` returned.
   */
  #linking:
    | { readonly from: TopicId; readonly done: (made: RelationId | undefined) => void }
    | undefined = undefined;
  /** The pointer while linking, so the preview follows it; unset by the keys. */
  #linkPointer: Point | undefined = undefined;

  /** What a search found, as asked for... */
  #highlightIds: ReadonlySet<TopicId> | undefined = undefined;
  /** ...and as drawn: a folded-away match shows on the topic folding it. */
  #highlighted: ReadonlySet<TopicId> | undefined = undefined;

  // Pan/click discrimination.
  #dragging = false;
  #dragMoved = false;
  #lastX = 0;
  #lastY = 0;
  #pressX = 0;
  #pressY = 0;

  constructor(options: MapViewOptions) {
    const context = options.canvas.getContext('2d');
    if (context === null) throw new Error('MapView: canvas has no 2d context');

    this.#canvas = options.canvas;
    this.#context = context;
    this.#host = options.host;
    this.#onStatus = options.onStatus;
    this.#onChange = options.onChange;
    this.#onAbsorbed = options.onAbsorbed;
    this.#onFollowLink = options.onFollowLink;
    this.#loadLinked = options.loadLinked;
    this.#files = options.files;
    this.#onAttachments = options.onAttachments;
    this.#onRefused = options.onRefused;
    this.#fixedTheme = options.theme;
    this.#document = options.document;
    this.#compose();
    this.#crdt = options.crdt;
    this.#layoutName = options.layout ?? DEFAULT_LAYOUT;
    this.#routing = options.routing ?? 'straight';

    // One measurer for the layout and the renderer, in the family the map is
    // drawn in: the lines drawn are then the lines measured, by construction.
    this.#text = canvasTextMeasurer((options.theme ?? LIGHT_THEME).fontFamily);
    // The map's field names and today, read when a topic is measured, so a
    // counter's or habit's chip gets a box wide enough to show in.
    this.#measure = decoratedMeasure(this.#text, () => ({
      // The drawn map's: it has the chip of the time rolled up, too.
      fields: this.#drawn.fields,
      today: todayLocal(),
    }));
    this.#layout = LAYOUTS[this.#layoutName](this.#drawn, this.#measure);
    this.#index = indexOf(this.#layout);
    this.#labels = labelsOf(this.#shown);
    this.#parents = parentsOf(this.#shown);
    // The central topic, selected: the keys work before anything is clicked,
    // and the panel shows the map's own topic rather than an empty "select one".
    this.#selected = this.#document.root;
    this.#viewport = {
      centreX: 0,
      centreY: 0,
      scale: 1,
      width: 0,
      height: 0,
      dpr: window.devicePixelRatio || 1,
    };

    // Keys go to the canvas, not to window. A library that listens on window
    // steals keystrokes from whatever else the host puts on screen - a menu, a
    // save dialog, a rename field - and the Tauri shell has all three.
    if (!this.#canvas.hasAttribute('tabindex')) this.#canvas.tabIndex = 0;

    this.#darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
    // The editor is a real DOM element, so it needs somewhere to live. The
    // canvas's own parent is the only element this class can be sure of.
    this.#editor = new InlineEditor(this.#canvas.parentElement ?? document.body);
    this.#wire();

    this.#observer = new ResizeObserver(() => {
      this.#resize();
      // Fit once, when the element finally has a real size. Fitting in the
      // constructor uses whatever size the canvas has at module-script time,
      // which can be zero, and leaves the map off-centre for good. Fitting on
      // EVERY resize is worse: it yanks the camera out from under a pan.
      if (!this.#fitted && this.#viewport.width > 0 && this.#viewport.height > 0) {
        this.#viewport = fitTo(this.#viewport, this.#layout.bounds);
        this.#fitted = true;
      }
      this.draw();
    });
    this.#observer.observe(this.#canvas);

    this.#resize();
    this.#requestDualityCheck();
    this.draw();
  }

  // ---- state a host may read ----

  get document(): MaporaDocument {
    return this.#document;
  }

  /**
   * Changes each time a map is opened here - another one, or the same one
   * again - and at no other time. What a host keeps for the map that is open
   * (its pictures, read from its folder) is good while this stays the same.
   * Not the document's id: every map made with New used to share one.
   */
  get openCount(): number {
    return this.#openCount;
  }

  /** What each topic's subtopics add up to in this map - derived, never written. ADR-0028. */
  get rollups(): ReturnType<typeof rollupsOf> {
    // Worked out again for a new week too: the time this week is a new sum.
    const week = thisWeek();
    if (this.#rollups?.of !== this.#document || this.#rollups.week !== week.from) {
      this.#rollups = {
        of: this.#document,
        week: week.from,
        value: rollupsOf(this.#document, { time: week }),
      };
    }
    return this.#rollups.value;
  }

  /** A topic's roll-up as the map shows it - counting only what the filter shows, when asked to. */
  rollupOf(id: TopicId): Rollup | undefined {
    return (this.#displayed ?? this.rollups).rollups.get(id);
  }

  /** How a topic takes part in roll-ups, inheritance resolved. */
  policyOf(id: TopicId): EffectivePolicy | undefined {
    return this.rollups.policy.get(id);
  }

  /** The filter in force, if any. */
  get filter():
    { readonly filter: TopicFilter; readonly rollupShown: boolean } | undefined {
    return this.#filter === undefined
      ? undefined
      : { filter: this.#filter.filter, rollupShown: this.#filter.rollupShown };
  }

  /**
   * Show only the topics `filter` matches, with the way to them - or, with
   * a filter that asks for nothing, every topic again. A way of looking:
   * nothing in the map changes. `rollupShown`: roll-ups count only what is shown.
   */
  setFilter(filter: TopicFilter | undefined, rollupShown = false): void {
    this.#filter =
      filter === undefined || !filters(filter)
        ? undefined
        : {
            filter,
            rollupShown,
            base: new Set(this.#composed.topics.map((t) => t.id)),
            keep: new Set(),
          };
    this.#relayout();
    this.draw();
  }

  /** Agents' proposals waiting in this map, as the app shows them. */
  get suggestions(): Suggestions {
    if (this.#suggestions?.of !== this.#document) {
      this.#suggestions = { of: this.#document, value: suggestionsOf(this.#document) };
    }
    return this.#suggestions.value;
  }

  get selected(): TopicId | undefined {
    return this.#selected;
  }

  get layoutName(): LayoutName {
    return this.#layoutName;
  }

  /** The camera. Read-only; a host may want to persist or restore it. */
  get viewport(): Viewport {
    return this.#viewport;
  }

  /** The current geometry, for a host placing its own overlay on a topic. */
  get layout(): Layout {
    return this.#layout;
  }

  /**
   * The whole map as laid out now, drawn for paper - see `mapToSvg`. Folded
   * branches stay folded and a linked map shown here is printed with it:
   * what prints is what the map shows, not the part of it in the window.
   */
  async printable(): Promise<PrintedMap> {
    // Inline, each once: a printout fetches nothing.
    const pictures = new Map<string, PrintedImage>();
    for (const topic of this.#shown.topics) {
      const image = topic.image;
      if (image === undefined || pictures.has(image.sha256)) continue;
      const bytes = await this.#files?.read(image.sha256);
      if (bytes !== undefined) {
        pictures.set(image.sha256, { href: await dataUrlOf(bytes, image.type) });
      }
    }
    return mapToSvg(
      this.#layout,
      this.#drawn,
      {
        rolledUp: this.#rolledUp,
        fromElsewhere: isShownFromElsewhere,
        shownHere: new Set(this.#expansions.keys()),
        text: this.#text,
        routing: this.#routing,
        today: todayLocal(),
        imageOf: (image) => pictures.get(image.sha256) ?? 'missing',
      },
      this.#labels,
    );
  }

  /**
   * The whole map as a PNG, drawn for paper like `printable`: twice as sharp
   * as the screen at actual size, or as sharp as a canvas this large may be -
   * browsers refuse one past about 16,000 pixels a side.
   */
  async pngOf(): Promise<Blob> {
    // Every picture decoded first, or the PNG would have frames where they go.
    for (const topic of this.#shown.topics) {
      const image = topic.image;
      if (image === undefined || this.#pictures.has(image.sha256)) continue;
      this.#pictures.set(image.sha256, 'loading');
      await this.#decodePicture(image);
    }
    const margin = 40;
    const { minX, minY, maxX, maxY } = this.#layout.bounds;
    const width = maxX - minX + 2 * margin;
    const height = maxY - minY + 2 * margin;
    const sharpness = Math.min(
      2,
      16_000 / width,
      16_000 / height,
      Math.sqrt(100e6 / (width * height)),
    );
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * sharpness);
    canvas.height = Math.ceil(height * sharpness);
    const context = canvas.getContext('2d');
    if (context === null)
      throw new Error('this browser will not draw a picture this large');
    drawMap(
      context,
      this.#layout,
      indexOf(this.#layout),
      {
        centreX: (minX + maxX) / 2,
        centreY: (minY + maxY) / 2,
        scale: 1,
        width,
        height,
        dpr: sharpness,
      },
      this.#drawn,
      {
        rolledUp: this.#rolledUp,
        theme: PRINT_THEME,
        fromElsewhere: isShownFromElsewhere,
        shownHere: new Set(this.#expansions.keys()),
        text: this.#text,
        routing: this.#routing,
        today: todayLocal(),
        imageOf: this.#imageOf,
        marginPx: margin,
      },
      this.#labels,
    );
    return new Promise((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob === null
            ? reject(new Error('the picture could not be made'))
            : resolve(blob),
        'image/png',
      ),
    );
  }

  // ---- pictures and attachments ----

  /** Whether topics here can take files: only where the map has somewhere to keep them. */
  get takesFiles(): boolean {
    return this.#files !== undefined;
  }

  /**
   * Give files to one of this map's own topics - see `AttachMode`. The files
   * go with the map first, then the topic changes, as one undoable edit.
   * Returns why any were not taken; `onRefused` hears it too.
   */
  async attachFiles(
    id: TopicId,
    given: readonly GivenFile[],
    mode: AttachMode = 'auto',
  ): Promise<readonly string[]> {
    if (this.#files === undefined || !this.#own(id) || given.length === 0) return [];
    const before = this.#document.topics.find((t) => t.id === id);
    const size =
      before?.image === undefined
        ? 'medium'
        : sizeNameOf(before.image.width, before.image.height);
    const attached = await attachFiles(given, this.#files, decodeSize, mode, size);
    // A picture that was missing may be whole again: added again over a bad copy.
    if (
      attached.image !== undefined &&
      this.#pictures.get(attached.image.sha256) === 'missing'
    ) {
      this.#pictures.delete(attached.image.sha256);
    }
    // Read again: the topic may have changed - or gone - while the files went in.
    const topic = this.#document.topics.find((t) => t.id === id);
    const patch = topic === undefined ? {} : attachedPatch(topic, attached);
    if (Object.keys(patch).length > 0) this.run([{ op: 'patchTopic', id, patch }]);
    const refused =
      topic === undefined &&
      (attached.image !== undefined || attached.attachments.length > 0)
        ? [...attached.refused, 'The topic was deleted before its files could be added.']
        : attached.refused;
    if (refused.length > 0) this.#onRefused?.(refused);
    return refused;
  }

  /**
   * Show a topic's picture at `size` - worked out from the picture's own
   * size, read again, so a small one can be made large again.
   */
  async resizePicture(id: TopicId, size: ImageSize): Promise<void> {
    const image = this.#document.topics.find((t) => t.id === id)?.image;
    if (image === undefined || !this.#own(id) || this.#files === undefined) return;
    const bytes = await this.#files.read(image.sha256);
    if (bytes === undefined) return;
    const natural = await decodeSize(bytes, image.type);
    const topic = this.#document.topics.find((t) => t.id === id);
    if (topic?.image?.sha256 !== image.sha256) return; // replaced meanwhile
    const { width, height } = shownSize(natural.width, natural.height, size);
    // Decoded again at the new size, or a picture made larger stays blurred.
    const decoded = this.#pictures.get(image.sha256);
    if (typeof decoded === 'object') decoded.close();
    this.#pictures.delete(image.sha256);
    this.run(resizePicture(topic, width, height));
  }

  /** Keep `bytes` with the map, for a note to name - `undefined` where the map keeps no files. */
  keepFile(bytes: Uint8Array): Promise<string | undefined> {
    return this.#files?.add(bytes) ?? Promise.resolve(undefined);
  }

  /** The bytes of one of this map's files - for "Save a copy". */
  readFile(name: string): Promise<Uint8Array | undefined> {
    return this.#files?.read(name) ?? Promise.resolve(undefined);
  }

  /** A picture to draw: decoded once, then drawn from memory; a frame until then. */
  #imageOf = (image: TopicImage): object | 'missing' | undefined => {
    const known = this.#pictures.get(image.sha256);
    if (known === 'missing' || (known !== undefined && known !== 'loading')) return known;
    if (known === undefined) {
      this.#pictures.set(image.sha256, 'loading');
      void this.#decodePicture(image);
    }
    return undefined;
  };

  async #decodePicture(image: TopicImage): Promise<void> {
    let decoded: ImageBitmap | 'missing' = 'missing';
    try {
      const bytes = await this.#files?.read(image.sha256);
      if (bytes !== undefined) {
        // Not at full size: a 24-megapixel photo shown 240 wide would hold
        // 96 MB for nothing. Sharp enough to zoom in on a few times.
        decoded = await createImageBitmap(
          new Blob([bytes as Uint8Array<ArrayBuffer>], { type: image.type }),
          {
            resizeWidth: Math.round(image.width * PICTURE_DETAIL),
            resizeQuality: 'high',
          },
        );
      }
    } catch {
      decoded = 'missing';
    }
    // Another map opened meanwhile: this one is not wanted.
    if (this.#pictures.get(image.sha256) !== 'loading') {
      if (decoded !== 'missing') decoded.close();
      return;
    }
    this.#pictures.set(image.sha256, decoded);
    this.draw();
  }

  #forgetPictures(): void {
    for (const picture of this.#pictures.values()) {
      if (typeof picture === 'object') picture.close();
    }
    this.#pictures.clear();
  }

  get dirty(): boolean {
    return this.#dirty;
  }

  /** Call after a successful save. */
  markSaved(): void {
    this.#dirty = false;
    this.#report();
  }

  /**
   * The merge state, to be saved beside the document.
   *
   * This is what makes a saved container MERGEABLE rather than merely readable.
   * The CLI writes no `crdt/state.loro` and says so when it saves, because it
   * builds no CRDT; a host that has one should write it. Committed first, so
   * pending local operations are in the snapshot rather than stranded.
   */
  crdtSnapshot(): Uint8Array {
    this.#crdt.commit();
    return this.#crdt.exportSnapshot();
  }

  /**
   * Take in changes another writer saved to this map - an agent's, another
   * window's - as merge state. Not this session's edits: no undo entry, and
   * whether this map has unsaved changes of its own does not change. True if
   * the map changed.
   */
  absorb(crdtState: Uint8Array): boolean {
    if (!this.#crdt.sharesHistoryWith(crdtState)) {
      throw new Error(
        'another copy of this map was started separately, so the two cannot be merged - close this window and reopen the map',
      );
    }
    this.#crdt.importBytes(crdtState);
    const merged = this.#crdt.project();
    if (serialiseDocument(merged) === serialiseDocument(this.#document)) return false;
    const before = this.#document;
    this.#document = merged;
    const alive = (id: TopicId | undefined) =>
      id !== undefined && merged.topics.some((t) => t.id === id);
    if (
      this.#selected !== undefined &&
      !alive(this.#selected) &&
      !isShownFromElsewhere(this.#selected)
    ) {
      this.#selected = merged.root;
    }
    if (
      this.#selectedRelation !== undefined &&
      !(merged.relations ?? []).some((r) => r.id === this.#selectedRelation)
    ) {
      this.#selectedRelation = undefined;
    }
    this.#requestDualityCheck();
    this.#relayout();
    this.draw();
    this.#onAbsorbed?.(before, merged);
    return true;
  }

  // ---- content ----

  /** Replace the document wholesale: a file was opened. */
  open(document: MaporaDocument, crdt: CrdtDocument): void {
    this.cancelLink();
    this.#document = document;
    this.#crdt = crdt;
    this.#history = emptyHistory;
    this.#historyChanged();
    this.#expansions.clear();
    this.#shownFolds.clear();
    this.#forgetPictures();
    this.#openCount += 1;
    this.#selected = document.root;
    this.#selectedRelation = undefined;
    this.#rejected = undefined;
    this.#dirty = false;
    this.#relayout();
    this.#viewport = fitTo(this.#viewport, this.#layout.bounds);
    this.#fitted = true;
    this.#requestDualityCheck();
    this.draw();
  }

  setLayout(name: LayoutName): void {
    this.#layoutName = name;
    this.#relayout();
    this.#viewport = fitTo(this.#viewport, this.#layout.bounds);
    this.draw();
  }

  get routing(): EdgeRouting {
    return this.#routing;
  }

  /**
   * Straight branches, or ones that turn only at right angles.
   *
   * A repaint, not a relayout: routing changes how an edge gets between two
   * boxes, never where the boxes are. Asking for `orthogonal` on a radial map
   * is accepted and drawn straight - there are no levels to run a lane
   * between, so the router says so rather than inventing an elbow.
   */
  setRouting(routing: EdgeRouting): void {
    this.#routing = routing;
    this.draw();
  }

  fit(): void {
    this.#viewport = fitTo(this.#viewport, this.#layout.bounds);
    this.draw();
  }

  select(id: TopicId | undefined): void {
    this.#selected = id;
    this.#selectedRelation = undefined;
    this.draw();
  }

  /** The selected relation, when one is selected instead of a topic. */
  get selectedRelation(): RelationId | undefined {
    return this.#selected === undefined ? this.#selectedRelation : undefined;
  }

  selectRelation(id: RelationId | undefined): void {
    this.#selected = undefined;
    this.#selectedRelation = id;
    this.draw();
  }

  /**
   * Rename a relation where its label sits: F2, Enter, a double-click or just
   * typing, as for a topic. Placed by `relationLabelPlate`, the function the
   * plate is drawn with.
   */
  beginEditRelation(id: RelationId, typed?: string): void {
    const relation = this.#document.relations?.find((r) => r.id === id);
    const placement =
      relation === undefined ? undefined : this.#relationPlacement(relation);
    if (relation === undefined || placement === undefined) return;
    this.cancelEdit();
    this.#selected = undefined;
    this.#selectedRelation = id;
    this.#editingRelation = id;
    this.#editor.open(
      placement,
      typed ?? relation.label,
      this.#theme(),
      (text) => {
        this.#editingRelation = undefined;
        const now = this.#document.relations?.find((r) => r.id === id);
        if (text !== null && now !== undefined) this.run(relabel(now, text));
        this.draw();
        this.focus();
      },
      typed === undefined ? 'all' : 'end',
    );
    this.draw();
  }

  /**
   * The editor over a relation's label. Wider than the plate - a short name
   * makes a narrow plate, and the new name is usually longer - and never in
   * type too small to read, whatever the zoom.
   */
  #relationPlacement(relation: {
    readonly from: TopicId;
    readonly to: TopicId;
    readonly label: string;
  }): EditorPlacement | undefined {
    const from = this.#layout.nodes.get(relation.from);
    const to = this.#layout.nodes.get(relation.to);
    if (from === undefined || to === undefined) return undefined;
    const { start, control, end } = relationPath(from, to);
    const plate = relationLabelPlate(start, control, end, relation.label, this.#text);
    const centre = worldToScreen(this.#viewport, {
      x: plate.x + plate.width / 2,
      y: plate.y + plate.height / 2,
    });
    const scale = this.#viewport.scale;
    const fontSize = Math.max(12, plate.fontSize * scale);
    const lineHeight = Math.round(fontSize * 1.35);
    const width = Math.max(160, plate.width * scale + 16);
    const height = Math.max(plate.height * scale, lineHeight + 8);
    return {
      left: this.#canvas.offsetLeft + centre.x - width / 2,
      top: this.#canvas.offsetTop + centre.y - height / 2,
      width,
      height,
      fontSize,
      lineHeight,
      padX: 8,
      padY: (height - lineHeight) / 2,
    };
  }

  /** The relation under a world point; a few screen pixels either side of its line count. */
  #relationAt(world: Point): RelationHit | undefined {
    return relationAt(
      this.#layout,
      this.#document,
      world,
      this.#text,
      6 / this.#viewport.scale,
    );
  }

  focus(): void {
    this.#canvas.focus();
  }

  /**
   * Select `id` and bring it on screen, unfolding whatever folds hide it - in
   * one undoable step, and only if something is folded. For find, and for
   * following a relation to its other end.
   */
  goTo(id: TopicId): void {
    // As composed, so a proposed topic is reached too, and one the filter
    // hides - kept in view, since it was gone to on purpose. Only the map's
    // own folds open.
    const byId = new Map(this.#composed.topics.map((t) => [t.id, t]));
    if (!byId.has(id) || (isShownFromElsewhere(id) && suggestedOrigin(id) === undefined))
      return;
    const unfold: Operation[] = [];
    for (
      let up = byId.get(id)?.parent ?? null;
      up !== null;
      up = byId.get(up)?.parent ?? null
    ) {
      if (byId.get(up)?.collapsed === true && !isShownFromElsewhere(up)) {
        unfold.push({ op: 'patchTopic', id: up, patch: { collapsed: undefined } });
      }
    }
    if (unfold.length > 0 && !this.run(unfold)) return;
    this.#selected = id;
    if (this.#filter !== undefined && !this.#layout.nodes.has(id)) {
      this.#filter.keep.add(id);
      this.#relayout();
    }
    this.#reveal(id);
    this.draw();
  }

  /** Zoom about the middle of the view, as a toolbar does; the wheel zooms about the pointer. */
  zoomBy(factor: number): void {
    const view = this.#viewport;
    this.#viewport = zoomAt(view, { x: view.width / 2, y: view.height / 2 }, factor);
    this.draw();
  }

  /**
   * Select whatever is at a point in the window - a topic, a relation, or
   * nothing - as a click would, and say which. For a context menu: a right
   * click acts on what it was over, so that becomes the selection first.
   */
  selectAt(client: { clientX: number; clientY: number }): 'topic' | 'relation' | 'map' {
    this.cancelEdit();
    const world = this.#worldAt(client);
    const topic = this.#index.hitTest(world);
    const relation = this.#relationAt(world);
    if (relation !== undefined && (relation.on === 'label' || topic === undefined)) {
      this.selectRelation(relation.id);
      return 'relation';
    }
    this.select(topic);
    return topic === undefined ? 'map' : 'topic';
  }

  /**
   * Where the selection is in the window, for a menu opened from the keys:
   * under the selected topic, or at the selected relation's label. The middle
   * of the map with nothing selected.
   */
  selectionAnchor(): { readonly x: number; readonly y: number } {
    const rect = this.#canvas.getBoundingClientRect();
    const view = this.#viewport;
    const inWindow = (point: Point): { x: number; y: number } => {
      const at = worldToScreen(view, point);
      return {
        x: rect.left + Math.min(Math.max(at.x, 0), rect.width),
        y: rect.top + Math.min(Math.max(at.y, 0), rect.height),
      };
    };
    const relation = this.selectedRelation;
    if (relation !== undefined) {
      const found = this.#document.relations?.find((r) => r.id === relation);
      const from = found === undefined ? undefined : this.#layout.nodes.get(found.from);
      const to = found === undefined ? undefined : this.#layout.nodes.get(found.to);
      if (found !== undefined && from !== undefined && to !== undefined) {
        const { start, control, end } = relationPath(from, to);
        const plate = relationLabelPlate(start, control, end, found.label, this.#text);
        return inWindow({ x: plate.x, y: plate.y + plate.height });
      }
    }
    const node =
      this.#selected === undefined ? undefined : this.#layout.nodes.get(this.#selected);
    if (node !== undefined) {
      return inWindow({ x: node.x - node.width / 2, y: node.y + node.height / 2 });
    }
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  /**
   * Where a topic is drawn in the window, in client pixels - or `undefined`
   * when it is not on the map now, or scrolled out of the canvas. For
   * anything placed beside a topic, as the suggestion bar is.
   */
  topicOnScreen(id: TopicId):
    | {
        readonly left: number;
        readonly top: number;
        readonly right: number;
        readonly bottom: number;
      }
    | undefined {
    const node = this.#layout.nodes.get(id);
    if (node === undefined) return undefined;
    const rect = this.#canvas.getBoundingClientRect();
    const topLeft = worldToScreen(this.#viewport, {
      x: node.x - node.width / 2,
      y: node.y - node.height / 2,
    });
    const bottomRight = worldToScreen(this.#viewport, {
      x: node.x + node.width / 2,
      y: node.y + node.height / 2,
    });
    const box = {
      left: rect.left + topLeft.x,
      top: rect.top + topLeft.y,
      right: rect.left + bottomRight.x,
      bottom: rect.top + bottomRight.y,
    };
    const inside =
      box.right > rect.left &&
      box.left < rect.right &&
      box.bottom > rect.top &&
      box.top < rect.bottom;
    return inside ? box : undefined;
  }

  /** On the map now - not folded away inside a collapsed branch. */
  isShown(id: TopicId): boolean {
    return this.#layout.nodes.has(id);
  }

  /** Ring these topics - what a search found. `undefined` clears them. */
  setHighlights(ids: ReadonlySet<TopicId> | undefined): void {
    this.#highlightIds = ids;
    this.#placeHighlights();
    this.draw();
  }

  /**
   * Where each highlight is drawn. A match folded away shows on the folded
   * topic that stands for it, so a search never finds something invisible.
   * One index for the lot: walking up through `#topicOf` per match scans the
   * whole document per step, and a search can match thousands.
   */
  #placeHighlights(): void {
    const ids = this.#highlightIds;
    if (ids === undefined || ids.size === 0) {
      this.#highlighted = undefined;
      return;
    }
    const parentOf = new Map(this.#document.topics.map((t) => [t.id, t.parent]));
    const shown = new Set<TopicId>();
    for (const id of ids) {
      let cursor: TopicId | null | undefined = id;
      while (cursor !== null && cursor !== undefined && !this.#layout.nodes.has(cursor)) {
        cursor = parentOf.get(cursor);
      }
      if (cursor !== null && cursor !== undefined) shown.add(cursor);
    }
    this.#highlighted = shown;
  }

  // ---- relations ----

  get linking(): boolean {
    return this.#linking !== undefined;
  }

  /**
   * Start a relation from `from` - the selection, by default. The next topic
   * clicked, or reached with the arrow keys and chosen with Enter, is its
   * other end; Escape cancels. Resolves with the new relation's id, or
   * `undefined` if none was made, so the caller can put the cursor in its
   * label.
   */
  beginLink(from?: TopicId): Promise<RelationId | undefined> {
    const source = from ?? this.#selected;
    if (!this.#own(source) || !this.#layout.nodes.has(source)) {
      return Promise.resolve(undefined);
    }
    this.cancelLink();
    this.cancelEdit();
    return new Promise((done) => {
      this.#linking = { from: source, done };
      this.#selected = source;
      this.#canvas.classList.add('linking');
      this.focus();
      this.draw();
    });
  }

  cancelLink(): void {
    this.#endLink(undefined);
  }

  #endLink(made: RelationId | undefined): void {
    const linking = this.#linking;
    if (linking === undefined) return;
    this.#linking = undefined;
    this.#linkPointer = undefined;
    this.#canvas.classList.remove('linking');
    this.draw();
    linking.done(made);
  }

  /** End the relation being made at `to`. Not at its own start: nothing relates to itself. */
  #finishLink(to: TopicId | undefined): void {
    const linking = this.#linking;
    if (linking === undefined || !this.#own(to) || to === linking.from) return;
    const relation: Relation = {
      id: this.#host.mintRelationId(),
      from: linking.from,
      to,
      // The format's word for a link nobody has named yet - a choice, not a blank.
      label: 'relates-to',
    };
    const made = this.run([{ op: 'addRelation', relation }]);
    // Back on the topic it was made from, where the panel lists it to be named.
    this.#selected = linking.from;
    this.#endLink(made ? relation.id : undefined);
  }

  /** Where the preview ends, and the topic it would join if it ended there. */
  #linkTarget(): { to: Point; target: TopicId | undefined } | undefined {
    const linking = this.#linking;
    if (linking === undefined) return undefined;
    const pointer = this.#linkPointer;
    const candidate =
      pointer !== undefined ? this.#index.hitTest(pointer) : this.#selected;
    const node =
      candidate !== undefined && candidate !== linking.from
        ? this.#layout.nodes.get(candidate)
        : undefined;
    if (node !== undefined) return { to: { x: node.x, y: node.y }, target: node.id };
    return pointer === undefined ? undefined : { to: pointer, target: undefined };
  }

  /**
   * The single change path. Everything a mutation has to do, in one place, so
   * that no caller can forget the CRDT or the duality check.
   */
  run(operations: readonly Operation[]): boolean {
    // Nothing to do is not an edit. Recorded, it was an undo step that undid
    // nothing - the next Ctrl+Z spent on it, the real edit before left as it
    // was. A link's end dropped back on its own other end did exactly that.
    if (operations.length === 0) return true;
    const result = apply(this.#document, operations, this.#ctx());
    if (!result.ok) {
      // Reported, not swallowed. An earlier version wrote this to a dataset
      // attribute nothing surfaced, and a silently refused operation looks
      // exactly like a key that never registered.
      this.#rejected = { code: result.error.code, message: result.error.message };
      this.#report();
      return false;
    }
    this.#rejected = undefined;

    // The bridge: mechanical effects into the CRDT, derived by diffing rather
    // than emitted per operation. ADR-0014.
    this.#crdt.applyEffects(diffToEffects(this.#document, result.document));
    // Through `record`, not a hand-built entry: an entry has to say what kind
    // it is, or undo cannot tell an edit from an undo.
    this.#history = record(this.#history, operations, result.inverse, this.#ctx());
    this.#historyChanged();
    this.#document = result.document;
    this.#dirty = true;

    this.#requestDualityCheck();
    this.#relayout();
    this.draw();
    this.#onChange?.(this.#document);
    return true;
  }

  undo(): boolean {
    return this.#revert(undoLast);
  }

  /** Re-apply the last undo - until a new edit makes that future unreachable. */
  redo(): boolean {
    return this.#revert(redoLast);
  }

  #revert(which: typeof undoLast): boolean {
    const result = which(this.#document, this.#history, this.#host.actor, this.#ctx());
    if (!result.ok) return false;
    this.#crdt.applyEffects(diffToEffects(this.#document, result.document));
    this.#document = result.document;
    this.#history = result.history;
    this.#historyChanged();
    this.#dirty = true;
    this.#requestDualityCheck();
    this.#relayout();
    this.draw();
    this.#onChange?.(this.#document);
    return true;
  }

  /**
   * Add a child of the selection - LAST among its children, where MindManager
   * puts one - and open it for typing.
   */
  addChild(): void {
    const parent = this.#selected ?? this.#document.root;
    if (!this.#own(parent)) return;
    this.#createAndEdit(parent, this.#childrenOf(parent).length);
  }

  /**
   * Add a topic straight after the selection and open it for typing:
   * MindManager's Enter - or straight before it, with Shift. The root has no
   * siblings, so there it adds a child.
   */
  addSibling(before = false): void {
    const selected = this.#selected;
    if (selected !== undefined && !this.#own(selected)) return;
    const topic = selected === undefined ? undefined : this.#topicOf(selected);
    if (topic === undefined || topic.parent === null) {
      this.addChild();
      return;
    }
    const position = this.#childrenOf(topic.parent).findIndex((t) => t.id === topic.id);
    this.#createAndEdit(topic.parent, before ? position : position + 1);
  }

  /**
   * Move the selection one place earlier (-1) or later (1) among its
   * siblings - Alt+Up and Alt+Down, the keys' version of dragging it there.
   */
  shiftSelection(delta: -1 | 1): void {
    const selected = this.#selected;
    if (!this.#own(selected)) return;
    const operations = shiftAmongSiblings(this.#document, selected, delta);
    if (operations.length > 0 && this.run(operations)) {
      this.#reveal(selected);
      this.draw();
    }
  }

  #createAndEdit(parent: TopicId, index: number): void {
    const id = this.#host.mintId();
    const created = this.run([
      ...this.#unfold(parent),
      { op: 'createTopic', id, parent, index, patch: { text: [{ t: 'New topic' }] } },
    ]);
    if (!created) return;
    this.#selected = id;
    this.#reveal(id);
    // Straight into the editor with the placeholder selected, so typing names
    // it - Enter, type, Enter, type builds a list without touching the mouse.
    this.beginEdit(id);
  }

  /**
   * Fold or unfold a topic's branch - Space, or a click on its "+N". An
   * operation like any other: undoable, saved, and merged between replicas.
   */
  toggleCollapse(id?: TopicId): void {
    const target = id ?? this.#selected;
    const topic = target === undefined ? undefined : this.#topicOf(target);
    if (topic === undefined) return;
    // A shown topic folds HERE: the other map is not this one's to change.
    if (!this.#own(topic.id)) {
      if (!this.#parents.has(topic.id)) return;
      if (!this.#shownFolds.delete(topic.id)) this.#shownFolds.add(topic.id);
      this.#relayout();
      this.draw();
      return;
    }
    if (topic.collapsed === true) {
      this.run([{ op: 'patchTopic', id: topic.id, patch: { collapsed: undefined } }]);
      return;
    }
    // A leaf has nothing to fold; it does not gain a flag nobody can see.
    if (this.#childrenOf(topic.id).length === 0) return;
    this.run([{ op: 'patchTopic', id: topic.id, patch: { collapsed: true } }]);
  }

  /**
   * The operation that unfolds `id`, if it is folded. Prepended to anything
   * that adds under a topic - a new child, a drop - so what was added does not
   * vanish into the fold the moment it is made, and one undo takes both back.
   */
  #unfold(id: TopicId): Operation[] {
    return this.#topicOf(id)?.collapsed === true
      ? [{ op: 'patchTopic', id, patch: { collapsed: undefined } }]
      : [];
  }

  /** Whether `id` has subtopics - shown or folded away. */
  hasSubtopics(id: TopicId): boolean {
    return this.#parents.has(id);
  }

  /** The nearest ancestor of a topic just removed that is still on the map; the root at worst. */
  #survivingAncestor(before: Layout, id: TopicId): TopicId {
    for (
      let up = before.nodes.get(id)?.parent ?? null;
      up !== null;
      up = before.nodes.get(up)?.parent ?? null
    ) {
      if (this.#layout.nodes.has(up)) return up;
    }
    return this.#document.root;
  }

  /** The nearest ancestor of `id` that is on screen. */
  #visibleAncestor(id: TopicId): TopicId | undefined {
    let cursor = this.#topicOf(id)?.parent ?? null;
    while (cursor !== null) {
      if (this.#layout.nodes.has(cursor)) return cursor;
      cursor = this.#topicOf(cursor)?.parent ?? null;
    }
    return undefined;
  }

  /** The folded topic whose "+N" marker is under `world`, if any. */
  #markerAt(world: Point): TopicId | undefined {
    for (const id of this.#layout.hidden.keys()) {
      const node = this.#layout.nodes.get(id);
      if (node === undefined) continue;
      const badge = collapseBadgeOf(node, this.#layout.flow);
      // A couple of pixels' grace: it is a small target.
      if (Math.hypot(world.x - badge.x, world.y - badge.y) <= badge.r + 2) return id;
    }
    return undefined;
  }

  /**
   * Copy the selected branch: returns the text for the clipboard, and keeps
   * the full branch for a paste back. `undefined` with nothing selected.
   */
  copy(): string | undefined {
    const selected = this.#selected;
    // From the map as shown: a topic shown from elsewhere copies like any other.
    const branch =
      selected === undefined ? undefined : branchOf(this.#composed, selected);
    if (branch === undefined) return undefined;
    const text = branchToText(branch);
    this.#copied = { text, branch };
    return text;
  }

  /** Copy, then delete - except the root, which can be copied but never removed. */
  cut(): string | undefined {
    if (!this.#own(this.#selected)) return undefined;
    const text = this.copy();
    if (text !== undefined && this.#selected !== this.#document.root)
      this.deleteSelection();
    return text;
  }

  /**
   * Paste as children of the selection (the root, with none), after any it
   * already has - one undo step. The full branch if this is our own copy,
   * otherwise `text` read as an indented outline.
   */
  paste(text: string): boolean {
    const parent = this.#selected ?? this.#document.root;
    if (!this.#own(parent)) return false;
    const source =
      this.#copied !== undefined && this.#copied.text === text
        ? this.#copied.branch
        : textToOutline(text);
    if (Array.isArray(source) && source.length === 0) return false;
    const pasted = pasteOperations(
      source,
      this.#document,
      parent,
      this.#childrenOf(parent).length,
      () => this.#host.mintId(),
    );
    if (!this.run([...this.#unfold(parent), ...pasted.operations])) return false;
    const first = pasted.roots[0];
    if (first !== undefined) {
      this.#selected = first;
      this.#reveal(first);
      this.draw();
    }
    return true;
  }

  /** Move the selection the way an arrow key points. See `navigate.ts`. */
  #step(direction: Direction): void {
    // Nothing selected: the first arrow selects the root, as in MindManager.
    const to =
      this.#selected === undefined
        ? this.#document.root
        : neighbour(this.#layout, this.#selected, direction);
    if (to === undefined) return;
    this.#selected = to;
    this.#reveal(to);
    this.draw();
  }

  /**
   * Pan just enough that `id` is on screen, with a margin - so the arrow keys
   * never walk the selection out of sight. Nothing moves if it already shows.
   */
  #reveal(id: TopicId): void {
    const node = this.#layout.nodes.get(id);
    if (node === undefined) return;
    const margin = 40;
    const view = this.#viewport;
    const topLeft = worldToScreen(view, {
      x: node.x - node.width / 2,
      y: node.y - node.height / 2,
    });
    const bottomRight = worldToScreen(view, {
      x: node.x + node.width / 2,
      y: node.y + node.height / 2,
    });
    let dx = 0;
    let dy = 0;
    if (topLeft.x < margin) dx = margin - topLeft.x;
    else if (bottomRight.x > view.width - margin)
      dx = view.width - margin - bottomRight.x;
    if (topLeft.y < margin) dy = margin - topLeft.y;
    else if (bottomRight.y > view.height - margin)
      dy = view.height - margin - bottomRight.y;
    if (dx !== 0 || dy !== 0) this.#viewport = pan(view, dx, dy);
  }

  /** `parent`'s children, in their order. */
  #childrenOf(parent: TopicId): Topic[] {
    return this.#document.topics
      .filter((t) => t.parent === parent)
      .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  }

  deleteSelection(): void {
    const relation = this.selectedRelation;
    if (relation !== undefined) {
      if (this.run([{ op: 'removeRelation', id: relation }])) {
        this.#selectedRelation = undefined;
        this.draw();
      }
      return;
    }
    const selected = this.#selected;
    if (!this.#own(selected) || selected === this.#document.root) return;
    const next = selectionAfterDelete(this.#document, selected);
    if (this.run([{ op: 'deleteSubtree', id: selected }])) {
      this.#selected = next;
      if (next !== undefined) this.#reveal(next);
      this.draw();
    }
  }

  get editing(): TopicId | undefined {
    return this.#editing;
  }

  /**
   * Edit a topic's text where it sits.
   *
   * The editor is a real `<textarea>` placed over the label's own rectangle,
   * which it gets from `textBoxOf` - the same function the renderer uses to
   * draw the label, so the box cannot land somewhere the text is not.
   */
  beginEdit(id?: TopicId, typed?: string): void {
    const target = id ?? this.#selected;
    if (!this.#own(target)) return;
    const node = this.#layout.nodes.get(target);
    if (node === undefined) return;

    this.#selected = target;
    this.#editing = target;
    const before = this.#labels.get(target) ?? '';

    // `typed`: the key that started the edit replaces the name, as typing on
    // a selected topic does in MindManager. Escape still restores the name.
    this.#editor.open(
      this.#placementFor(node),
      typed ?? before,
      this.#theme(),
      (text) => {
        this.#editing = undefined;
        if (text !== null && text !== before) {
          this.run([{ op: 'patchTopic', id: target, patch: { text: [{ t: text }] } }]);
        }
        this.draw();
        this.focus();
      },
      typed === undefined ? 'all' : 'end',
    );
    this.draw();
  }

  /** Abandon an open edit without applying it. */
  cancelEdit(): void {
    if (this.#editing === undefined && this.#editingRelation === undefined) return;
    this.#editing = undefined;
    this.#editingRelation = undefined;
    this.#editor.close();
    this.draw();
  }

  // ---- drawing ----

  draw(): void {
    const started = performance.now();
    // A topic selected since the relation was wins; see `#selectedRelation`.
    if (this.#selected !== undefined) this.#selectedRelation = undefined;
    const link = this.#linkTarget();
    const relinkTo = this.#relinkTarget();
    // While linking, the topic the relation starts from stays marked too.
    const selected = new Set<TopicId>();
    if (this.#selected !== undefined) selected.add(this.#selected);
    if (this.#linking !== undefined) selected.add(this.#linking.from);
    const target = this.#dropTarget ?? link?.target ?? relinkTo?.target;
    this.#stats = drawMap(
      this.#context,
      this.#layout,
      this.#index,
      this.#viewport,
      this.#drawn,
      {
        rolledUp: this.#rolledUp,
        theme: this.#theme(),
        fromElsewhere: isShownFromElsewhere,
        shownHere: new Set(this.#expansions.keys()),
        text: this.#text,
        routing: this.#routing,
        today: todayLocal(),
        imageOf: this.#imageOf,
        selected,
        ...(this.#moving !== undefined ? { dragging: this.#moving } : {}),
        ...(target !== undefined ? { dropTarget: target } : {}),
        ...(this.#highlighted !== undefined ? { highlighted: this.#highlighted } : {}),
        ...(this.#selectedRelation !== undefined
          ? { selectedRelation: this.#selectedRelation }
          : {}),
        ...(link !== undefined && this.#linking !== undefined
          ? { linkPreview: { from: this.#linking.from, to: link.to } }
          : relinkTo !== undefined
            ? { linkPreview: { from: relinkTo.fixed, to: relinkTo.to } }
            : {}),
        ...(this.#dropPlan?.kind === 'sibling' ? { dropLine: this.#dropPlan.line } : {}),
      },
      this.#labels,
    );
    this.#drawMs = performance.now() - started;

    // Keep an open editor glued to its topic through pan and zoom, rather than
    // closing the edit or letting the box drift off the node.
    if (this.#editing !== undefined) {
      const node = this.#layout.nodes.get(this.#editing);
      if (node !== undefined) this.#editor.place(this.#placementFor(node));
    }
    if (this.#editingRelation !== undefined) {
      const relation = this.#document.relations?.find(
        (r) => r.id === this.#editingRelation,
      );
      const placement =
        relation === undefined ? undefined : this.#relationPlacement(relation);
      if (placement !== undefined) this.#editor.place(placement);
    }

    this.#report();
  }

  destroy(): void {
    this.#dualityCheck.cancel();
    this.#editor.close();
    this.#observer.disconnect();
    this.#abort.abort();
  }

  // ---- internals ----

  #ctx(): OpContext {
    return { actor: this.#host.actor, at: this.#host.now() };
  }

  #theme(): Theme {
    return this.#fixedTheme ?? (this.#darkQuery.matches ? DARK_THEME : LIGHT_THEME);
  }

  /** The label's world rect, converted to CSS pixels for the editor. */
  #placementFor(node: LayoutNode) {
    const box = textBoxOf(node, this.#topicOf(node.id));
    const topLeft = worldToScreen(this.#viewport, { x: box.x, y: box.y });
    const bottomRight = worldToScreen(this.#viewport, {
      x: box.x + box.width,
      y: box.y + box.height,
    });
    return {
      left: this.#canvas.offsetLeft + topLeft.x,
      top: this.#canvas.offsetTop + topLeft.y,
      width: bottomRight.x - topLeft.x,
      height: bottomRight.y - topLeft.y,
      // World units scaled to the screen, so the text does not jump size when
      // the editor opens over it.
      fontSize: box.fontSize * this.#viewport.scale,
      lineHeight: box.lineHeight * this.#viewport.scale,
      padX: box.padX * this.#viewport.scale,
      padY: box.padY * this.#viewport.scale,
    };
  }

  /** A topic as shown - this map's own, or one shown from a linked map. */
  #topicOf(id: TopicId) {
    return this.#composed.topics.find((topic) => topic.id === id);
  }

  /** This map's own topic, which can be edited - not one shown from elsewhere. */
  #own(id: TopicId | undefined): id is TopicId {
    return id !== undefined && !isShownFromElsewhere(id);
  }

  /** Whether the linked map is shown under `id`. */
  isShownHere(id: TopicId): boolean {
    return this.#expansions.has(id);
  }

  /**
   * Show the linked map under a topic - the selection's by default - or hide
   * it again. Read when shown, through the host's `loadLinked`; a snapshot,
   * so hiding and showing again reads it afresh.
   */
  async toggleShownHere(id?: TopicId): Promise<void> {
    const target = id ?? this.#selected;
    if (!this.#own(target)) return;
    if (this.#expansions.delete(target)) {
      this.#relayout();
      this.draw();
      return;
    }
    const href = this.#topicOf(target)?.link?.href;
    if (
      href === undefined ||
      linkKind(href) !== 'map' ||
      this.#loadLinked === undefined
    ) {
      return;
    }
    const document = await this.#loadLinked(href, target);
    // The map may have moved on while it was read.
    if (document === undefined || this.#topicOf(target)?.link?.href !== href) return;
    this.#expansions.set(target, { href, document });
    // Under a folded topic it would show nothing: unfold it, as adding does.
    const unfold = this.#unfold(target);
    if (unfold.length === 0 || !this.run(unfold)) this.#relayout();
    this.#reveal(target);
    this.draw();
  }

  /**
   * A topic shown from a linked map, and the link it was shown through - for
   * a panel to show it read-only. `undefined` for this map's own topics.
   */
  shownTopic(id: TopicId): { readonly topic: Topic; readonly href: string } | undefined {
    const origin = shownOrigin(id);
    const expansion =
      origin === undefined ? undefined : this.#expansions.get(origin.from);
    const topic = this.#topicOf(id);
    if (expansion === undefined || topic === undefined) return undefined;
    return { topic, href: expansion.href };
  }

  /** Open the map a shown topic is from, at that topic - to change it there. */
  openShownTopic(id: TopicId): boolean {
    const origin = shownOrigin(id);
    const expansion =
      origin === undefined ? undefined : this.#expansions.get(origin.from);
    if (
      origin === undefined ||
      expansion === undefined ||
      this.#onFollowLink === undefined
    ) {
      return false;
    }
    // Its id in its own map is the last part: shown topics are not nested.
    this.#onFollowLink(expansion.href, origin.from, origin.id);
    return true;
  }

  /**
   * Follow a topic's link - the selection's by default - by handing it to the
   * host. Never done by anything but a person asking: a click on the mark,
   * Ctrl+Enter, Open. A map is a file someone may have sent you.
   */
  followLink(id?: TopicId): boolean {
    const target = id ?? this.#selected;
    const href = target === undefined ? undefined : this.#topicOf(target)?.link?.href;
    if (target === undefined || href === undefined || this.#onFollowLink === undefined) {
      return false;
    }
    this.#onFollowLink(href, target);
    return true;
  }

  /** The topic whose link mark is under a world point, a few screen pixels either side counting. */
  #linkAt(world: Point): TopicId | undefined {
    const hit = this.#index.hitTest(world);
    const node = hit === undefined ? undefined : this.#layout.nodes.get(hit);
    if (hit === undefined || node === undefined) return undefined;
    const badge = linkBadgeOf(node, this.#topicOf(hit));
    if (badge === undefined) return undefined;
    const slack = 3 / this.#viewport.scale;
    const over =
      world.x >= badge.x - slack &&
      world.x <= badge.x + badge.width + slack &&
      world.y >= badge.y - slack &&
      world.y <= badge.y + badge.height + slack;
    return over ? hit : undefined;
  }

  /** The topic whose paperclip is under a world point. */
  #attachmentsAt(world: Point): TopicId | undefined {
    const hit = this.#index.hitTest(world);
    const node = hit === undefined ? undefined : this.#layout.nodes.get(hit);
    if (hit === undefined || node === undefined) return undefined;
    const badge = attachmentBadgeOf(node, this.#topicOf(hit));
    if (badge === undefined) return undefined;
    const slack = 3 / this.#viewport.scale;
    const over =
      world.x >= badge.x - slack &&
      world.x <= badge.x + badge.width + slack &&
      world.y >= badge.y - slack &&
      world.y <= badge.y + badge.height + slack;
    return over ? hit : undefined;
  }

  /** The topic whose "show here" toggle is under a world point. */
  #showHereAt(world: Point): TopicId | undefined {
    const hit = this.#index.hitTest(world);
    const node = hit === undefined ? undefined : this.#layout.nodes.get(hit);
    if (hit === undefined || node === undefined) return undefined;
    const badge = showHereBadgeOf(node, this.#topicOf(hit));
    if (badge === undefined) return undefined;
    const slack = 3 / this.#viewport.scale;
    const over =
      world.x >= badge.x - slack &&
      world.x <= badge.x + badge.width + slack &&
      world.y >= badge.y - slack &&
      world.y <= badge.y + badge.height + slack;
    return over ? hit : undefined;
  }

  /**
   * Where a drop over `world` would go - nowhere over a topic shown from
   * elsewhere, which cannot be given subtopics or siblings here.
   */
  #dropOver(world: Point, moving: TopicId): DropPlan | undefined {
    const hit = this.#index.hitTest(world);
    if (hit !== undefined && !this.#own(hit)) return undefined;
    const plan = dropPlan(this.#layout, moving, world, hit);
    return plan === undefined || !this.#own(plan.parent) ? undefined : plan;
  }

  /** Canvas-relative world point for a pointer event. */
  #worldAt(event: { clientX: number; clientY: number }): Point {
    const rect = this.#canvas.getBoundingClientRect();
    return screenToWorld(this.#viewport, {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
  }

  /** Where dropping would put the dragged topic. The rules live in `drop.ts`. */
  /** Where the dragged topic would go from `world`, kept for drawing and for the drop. */
  #planDrop(world: Point): void {
    const moving = this.#moving;
    this.#dropPlan = moving === undefined ? undefined : this.#dropOver(world, moving);
    // "Under it" outlines the topic; "beside it" draws a line instead.
    this.#dropTarget =
      this.#dropPlan?.kind === 'child' ? this.#dropPlan.parent : undefined;
  }

  #commitDrop(): void {
    const moving = this.#moving;
    const plan = this.#dropPlan;
    this.#moving = undefined;
    this.#dropTarget = undefined;
    this.#dropPlan = undefined;
    if (moving === undefined || plan === undefined) {
      this.draw();
      return;
    }
    if (plan.kind === 'sibling') {
      this.run([{ op: 'moveTopic', id: moving, parent: plan.parent, index: plan.index }]);
      return;
    }
    // Last among the new parent's subtopics, counted from the document so a
    // folded parent's hidden children count too - and unfolded, so what was
    // dropped does not vanish into the fold.
    const index = this.#childrenOf(plan.parent).filter((c) => c.id !== moving).length;
    this.run([
      ...this.#unfold(plan.parent),
      { op: 'moveTopic', id: moving, parent: plan.parent, index },
    ]);
  }

  /** The end of the selected relation whose handle is under `world`, if any. */
  #handleAt(world: Point): { relation: RelationId; end: 'from' | 'to' } | undefined {
    const id = this.selectedRelation;
    const relation =
      id === undefined ? undefined : this.#document.relations?.find((r) => r.id === id);
    const from =
      relation === undefined ? undefined : this.#layout.nodes.get(relation.from);
    const to = relation === undefined ? undefined : this.#layout.nodes.get(relation.to);
    if (id === undefined || from === undefined || to === undefined) return undefined;
    const handles = relationHandles(from, to);
    // A little more than the handle drawn: it is a small thing to hit.
    const reach = (HANDLE_RADIUS_PX + 4) / this.#viewport.scale;
    for (const end of ['from', 'to'] as const) {
      const at = handles[end];
      if (Math.hypot(world.x - at.x, world.y - at.y) <= reach)
        return { relation: id, end };
    }
    return undefined;
  }

  /** The preview while an end is dragged: from the end that stays, to the pointer or the topic under it. */
  #relinkTarget():
    { fixed: TopicId; to: Point; target: TopicId | undefined } | undefined {
    const relinking = this.#relinking;
    const pointer = this.#relinkPointer;
    const relation =
      relinking === undefined
        ? undefined
        : this.#document.relations?.find((r) => r.id === relinking.relation);
    if (relinking === undefined || pointer === undefined || relation === undefined) {
      return undefined;
    }
    const fixed = relinking.end === 'from' ? relation.to : relation.from;
    const hit = this.#index.hitTest(pointer);
    const node =
      hit !== undefined && hit !== fixed ? this.#layout.nodes.get(hit) : undefined;
    return node !== undefined
      ? { fixed, to: { x: node.x, y: node.y }, target: node.id }
      : { fixed, to: pointer, target: undefined };
  }

  /** Drop the dragged end on `target`. Anywhere else, it goes back where it was. */
  #finishRelink(target: TopicId | undefined): void {
    if (!this.#own(target)) target = undefined;
    const relinking = this.#relinking;
    this.#relinking = undefined;
    this.#relinkPointer = undefined;
    const relation =
      relinking === undefined
        ? undefined
        : this.#document.relations?.find((r) => r.id === relinking.relation);
    if (relinking !== undefined && relation !== undefined && target !== undefined) {
      this.run(relink(relation, relinking.end, target));
    }
    this.draw();
  }

  #relayout(): void {
    const started = performance.now();
    const previous = this.#layout;
    // A linked map stays shown only while its topic still links to it.
    for (const [from, expansion] of this.#expansions) {
      if (
        this.#document.topics.find((t) => t.id === from)?.link?.href !== expansion.href
      ) {
        this.#expansions.delete(from);
      }
    }
    this.#compose();
    this.#layout = LAYOUTS[this.#layoutName](this.#drawn, this.#measure);
    this.#index = indexOf(this.#layout);
    this.#labels = labelsOf(this.#shown);
    this.#parents = parentsOf(this.#shown);
    this.#layoutMs = performance.now() - started;
    if (this.#highlightIds !== undefined) this.#placeHighlights();

    // A selection must name a topic that still exists, and this is the one
    // place every mutation path already has to pass through - so pruning here
    // cannot be forgotten by a path added later. Calling it at each mutation
    // site instead is how the bug below survived in the first place.
    //
    // Undoing a `createTopic` deletes the topic the previous step selected, and
    // nothing cleared the selection: the next Tab then asked `apply` to parent
    // a child to an id no longer in the document, which it refused with
    // `unknown-topic: no parent`. What the user saw was a dead keystroke. The
    // same stale id made Delete fail with `unknown-topic: no topic`.
    //
    // A topic folded away is still there, just not on screen; its nearest
    // visible ancestor - the folded topic standing for it - takes the
    // selection, or Tab and the arrow keys would act on something unseen.
    //
    // A topic that is gone hands the selection to the nearest ancestor that
    // is not, found in the layout from before: clearing it left the keys dead
    // after every undone Enter, until something was clicked.
    // A proposed topic just accepted is in the map now, under its own id.
    const accepted =
      this.#selected === undefined ? undefined : suggestedOrigin(this.#selected);
    if (accepted !== undefined && this.#layout.nodes.has(accepted))
      this.#selected = accepted;
    if (this.#selected !== undefined && !this.#layout.nodes.has(this.#selected)) {
      this.#selected = this.#labels.has(this.#selected)
        ? this.#visibleAncestor(this.#selected)
        : this.#survivingAncestor(previous, this.#selected);
    }
    // Likewise a relation: deleted, undone, or an end folded away.
    if (this.#selectedRelation !== undefined) {
      const relation = this.#document.relations?.find(
        (r) => r.id === this.#selectedRelation,
      );
      if (
        relation === undefined ||
        !this.#layout.nodes.has(relation.from) ||
        !this.#layout.nodes.has(relation.to)
      ) {
        this.#selectedRelation = undefined;
      }
    }
  }

  /** The three steps from the map to what is drawn - see `#composed`. */
  #compose(): void {
    const composed = composeShown(
      composeSuggested(this.#document, this.suggestions),
      this.#expansions,
      this.#shownFolds,
    );
    this.#composed = composed;
    const all = this.rollups;
    const filter = this.#filter;
    let shown: Set<TopicId> | undefined;
    if (filter === undefined) {
      this.#shown = composed;
    } else {
      const keep = new Set(filter.keep);
      if (this.#selected !== undefined) keep.add(this.#selected);
      for (const topic of composed.topics)
        if (!filter.base.has(topic.id)) keep.add(topic.id);
      shown = shownBy(
        composed,
        filter.filter,
        { today: todayLocal(), rollups: all.rollups, fields: composed.fields },
        keep,
      );
      const visible = shown;
      this.#shown = {
        ...composed,
        topics: composed.topics.filter((t) => visible.has(t.id)),
        ...(composed.relations !== undefined
          ? {
              relations: composed.relations.filter(
                (r) => visible.has(r.from) && visible.has(r.to),
              ),
            }
          : {}),
      };
    }
    const counted = shown;
    this.#displayed =
      filter?.rollupShown === true && counted !== undefined
        ? rollupsOf(this.#document, { counts: (id) => counted.has(id), time: thisWeek() })
        : all;
    const displayed = this.#displayed.rollups;
    const rolledUp = new Set<TopicId>();
    const today = todayLocal();
    // Once, not once a topic: each read of `rollups` works out the week.
    const policy = all.policy;
    let timed = false;
    const topics =
      displayed.size === 0
        ? this.#shown.topics
        : this.#shown.topics.map((topic) => {
            const rollup = displayed.get(topic.id);
            if (rollup === undefined || policy.get(topic.id) === 'leaf') return topic;
            let drawn = topic;
            if (rollup.progress !== undefined) {
              rolledUp.add(topic.id);
              drawn = {
                ...drawn,
                task: { ...drawn.task, progress: Math.round(rollup.progress) },
              };
            }
            if (rollup.minutes !== undefined) {
              timed = true;
              drawn = {
                ...drawn,
                fields: {
                  ...drawn.fields,
                  [ROLLED_TIME]: { logged: { [today]: rollup.minutes } },
                },
              };
            }
            return drawn;
          });
    this.#drawn =
      topics === this.#shown.topics
        ? this.#shown
        : {
            ...this.#shown,
            topics,
            ...(timed
              ? {
                  fields: {
                    ...this.#shown.fields,
                    [ROLLED_TIME]: { label: 'Σ', kind: 'time' },
                  },
                }
              : {}),
          };
    this.#rolledUp = rolledUp;
  }

  #historyChanged(): void {
    this.#canUndo = undoDepth(this.#history, this.#host.actor) > 0;
    this.#canRedo = redoDepth(this.#history, this.#host.actor) > 0;
  }

  #requestDualityCheck(): void {
    this.#duality = 'checking';
    this.#dualityCheck.request();
  }

  #checkDuality(): void {
    // Computed, never assumed. An earlier version initialised this to `true`
    // and only recomputed on the first edit, so the indicator read "ok" while
    // the CRDT held one node and the document held forty.
    this.#duality =
      serialiseDocument(this.#crdt.project()) === serialiseDocument(this.#document)
        ? 'ok'
        : 'broken';
    this.#report();
  }

  #resize(): void {
    const rect = this.#canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.#canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.#canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.#viewport = { ...this.#viewport, width: rect.width, height: rect.height, dpr };
  }

  /** Counted once for each state of the record: the status is asked for at every turn. */
  #unreviewed(): number {
    const of = this.#document.written;
    if (this.#written?.of !== of || this.#written === undefined) {
      this.#written = { of, count: unreviewed(this.#document).length };
    }
    return this.#written.count;
  }

  /** What `onStatus` reports, read now - for a command run from a key or a menu. */
  get status(): MapViewStatus {
    return {
      topics: this.#document.topics.length,
      selected: this.#selected,
      layoutName: this.#layoutName,
      routing: this.#routing,
      layoutMs: this.#layoutMs,
      drawMs: this.#drawMs,
      duality: this.#duality,
      draw: this.#stats,
      rejected: this.#rejected,
      dirty: this.#dirty,
      linking: this.#linking !== undefined,
      canUndo: this.#canUndo,
      canRedo: this.#canRedo,
      selectedRelation: this.selectedRelation,
      selectedElsewhere:
        this.#selected !== undefined && isShownFromElsewhere(this.#selected),
      suggestions: this.suggestions.list.length,
      written: this.#unreviewed(),
      filtered:
        this.#filter === undefined
          ? undefined
          : { shown: this.#shown.topics.length, total: this.#composed.topics.length },
    };
  }

  #report(): void {
    this.#onStatus?.(this.status);
  }

  #wire(): void {
    const signal = this.#abort.signal;
    const canvas = this.#canvas;

    canvas.addEventListener(
      'pointerdown',
      (event) => {
        canvas.focus();
        // The right button opens a menu (see `selectAt`), it does not pan or drag.
        if (event.button === 2) return;
        this.#dragging = true;
        this.#dragMoved = false;
        this.#lastX = event.clientX;
        this.#lastY = event.clientY;
        this.#pressX = event.clientX;
        this.#pressY = event.clientY;

        // A selected relation's handle first: it sits over the map, and a
        // press on it means "move this end".
        const world = this.#worldAt(event);
        const handle = this.#handleAt(world);
        if (handle !== undefined) {
          this.#relinking = handle;
          this.#relinkPointer = world;
          this.#pressed = undefined;
        } else {
          // A press on a topic might become a drag; a press on empty space is
          // a pan. Which one stays undecided until the pointer moves - see
          // `#pressed`. The root is excluded because `apply` refuses to move
          // it. Never while linking: there a press on a topic chooses it.
          const hit = this.#index.hitTest(world);
          this.#pressed =
            hit === this.#document.root || !this.#own(hit) || this.#linking !== undefined
              ? undefined
              : hit;
        }

        canvas.classList.add('dragging');
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // A synthetic or already-released pointer. Capture only helps when
          // dragging past the canvas edge, so losing it is not a failure.
        }
      },
      { signal },
    );

    canvas.addEventListener(
      'pointermove',
      (event) => {
        if (!this.#dragging) {
          // A hand over a link's mark, which a click follows.
          canvas.classList.toggle(
            'over-link',
            this.#linking === undefined &&
              (this.#linkAt(this.#worldAt(event)) !== undefined ||
                this.#showHereAt(this.#worldAt(event)) !== undefined ||
                this.#attachmentsAt(this.#worldAt(event)) !== undefined),
          );
          if (this.#linking !== undefined) {
            this.#linkPointer = this.#worldAt(event);
            this.draw();
          }
          return;
        }
        const dx = event.clientX - this.#lastX;
        const dy = event.clientY - this.#lastY;
        this.#lastX = event.clientX;
        this.#lastY = event.clientY;

        // Distance from where the press STARTED, not since the last event. A
        // slow, careful drag arrives as a stream of 1-3px moves; measured one
        // at a time none of them crosses the threshold, and the deliberate drag
        // would be exactly the one that never registers.
        const travelled =
          Math.abs(event.clientX - this.#pressX) + Math.abs(event.clientY - this.#pressY);
        if (travelled > 2) this.#dragMoved = true;

        if (this.#relinking !== undefined) {
          this.#relinkPointer = this.#worldAt(event);
          this.draw();
          return;
        }

        // Promote a press on a topic into a move once it has travelled far
        // enough to be meant.
        if (this.#moving === undefined && this.#pressed !== undefined) {
          if (travelled <= DRAG_THRESHOLD) return;
          this.#moving = this.#pressed;
          this.#selected = this.#pressed;
          this.cancelEdit();
        }

        if (this.#moving !== undefined) {
          this.#planDrop(this.#worldAt(event));
          this.draw();
          return;
        }

        this.#viewport = pan(this.#viewport, dx, dy);
        this.draw();
      },
      { signal },
    );

    canvas.addEventListener(
      'pointerup',
      (event) => {
        this.#dragging = false;
        this.#pressed = undefined;
        canvas.classList.remove('dragging');

        if (this.#relinking !== undefined) {
          this.#finishRelink(
            this.#dragMoved ? this.#index.hitTest(this.#worldAt(event)) : undefined,
          );
          return;
        }
        if (this.#moving !== undefined) {
          this.#commitDrop();
          return;
        }
        if (this.#dragMoved) return; // a pan, not a click

        const world = this.#worldAt(event);
        if (this.#linking !== undefined) {
          this.#finishLink(this.#index.hitTest(world));
          return;
        }
        // A click on a map link's toggle shows that map here, or hides it.
        const showHere = this.#showHereAt(world);
        if (showHere !== undefined) {
          this.#selected = showHere;
          this.#selectedRelation = undefined;
          this.draw();
          void this.toggleShownHere(showHere);
          return;
        }
        // A click on a topic's link mark follows it - selecting the topic
        // first, so Back comes home to it.
        const linkFrom = this.#linkAt(world);
        if (linkFrom !== undefined) {
          this.#selected = linkFrom;
          this.#selectedRelation = undefined;
          this.draw();
          this.followLink(linkFrom);
          return;
        }
        // A click on a paperclip shows that topic's attachments.
        const clipped = this.#attachmentsAt(world);
        if (clipped !== undefined) {
          this.#selected = clipped;
          this.#selectedRelation = undefined;
          this.draw();
          this.#onAttachments?.(clipped);
          return;
        }
        const marker = this.#markerAt(world);
        if (marker !== undefined) {
          this.#selected = marker;
          this.toggleCollapse(marker);
          return;
        }
        // A label is drawn over topics, so it wins over one; a topic wins
        // over the bare line passing behind it.
        const topic = this.#index.hitTest(world);
        const relation = this.#relationAt(world);
        if (relation !== undefined && (relation.on === 'label' || topic === undefined)) {
          this.selectRelation(relation.id);
          return;
        }
        this.#selected = topic;
        this.#selectedRelation = undefined;
        this.draw();
      },
      { signal },
    );

    // A cancelled gesture - Escape, a lost pointer, the window losing focus -
    // must not leave a topic stuck in the faded "being dragged" state.
    canvas.addEventListener(
      'pointercancel',
      () => {
        this.#dragging = false;
        this.#pressed = undefined;
        this.#moving = undefined;
        this.#dropTarget = undefined;
        this.#dropPlan = undefined;
        this.#relinking = undefined;
        this.#relinkPointer = undefined;
        canvas.classList.remove('dragging');
        this.draw();
      },
      { signal },
    );

    // The clipboard EVENTS, not navigator.clipboard: they need no permission
    // prompt, and they are what Ctrl+C, Ctrl+X and Ctrl+V raise.
    //
    // Heard on the DOCUMENT, and taken only while the map has the keyboard.
    // A browser raises them at the element holding the text selection, or at
    // the body when there is none - and on a canvas there never is one. These
    // listened on the canvas at first, which heard only events a test
    // dispatched at it by hand: the tests passed, and Ctrl+C in Edge copied
    // nothing. While a name or a note is being edited, the text box has the
    // keyboard, so there they copy and paste text, as they should.
    const doc = canvas.ownerDocument;
    const mapHasKeys = (): boolean => doc.activeElement === canvas;
    for (const kind of ['copy', 'cut'] as const) {
      doc.addEventListener(
        kind,
        (event) => {
          if (!mapHasKeys()) return;
          const text = kind === 'copy' ? this.copy() : this.cut();
          if (text === undefined || event.clipboardData === null) return;
          event.clipboardData.setData('text/plain', text);
          event.preventDefault();
        },
        { signal },
      );
    }
    doc.addEventListener(
      'paste',
      (event) => {
        if (!mapHasKeys()) return;
        // A picture or a file copied elsewhere goes to the selected topic.
        const pasted = [...(event.clipboardData?.files ?? [])];
        const target = this.#selected;
        if (
          pasted.length > 0 &&
          target !== undefined &&
          this.#own(target) &&
          this.takesFiles
        ) {
          event.preventDefault();
          void givenFrom(pasted).then((given) => this.attachFiles(target, given));
          return;
        }
        const text = event.clipboardData?.getData('text/plain') ?? '';
        if (text.trim() === '') return;
        event.preventDefault();
        this.paste(text);
      },
      { signal },
    );

    // Files dragged in from outside: onto a topic, they become its picture
    // or its attachments. The topic they would land on is outlined.
    const carriesFiles = (event: DragEvent): boolean =>
      event.dataTransfer?.types.includes('Files') === true && this.takesFiles;
    const fileTarget = (event: DragEvent): TopicId | undefined => {
      const hit = this.#index.hitTest(this.#worldAt(event));
      return hit !== undefined && this.#own(hit) ? hit : undefined;
    };
    canvas.addEventListener(
      'dragover',
      (event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        const target = fileTarget(event);
        event.dataTransfer!.dropEffect = target === undefined ? 'none' : 'copy';
        if (this.#dropTarget !== target) {
          this.#dropTarget = target;
          this.draw();
        }
      },
      { signal },
    );
    canvas.addEventListener(
      'dragleave',
      () => {
        if (this.#dropTarget === undefined || this.#dragging) return;
        this.#dropTarget = undefined;
        this.draw();
      },
      { signal },
    );
    canvas.addEventListener(
      'drop',
      (event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        const target = fileTarget(event);
        this.#dropTarget = undefined;
        if (target === undefined) {
          this.draw();
          return;
        }
        this.#selected = target;
        this.#selectedRelation = undefined;
        this.draw();
        void givenFrom([...event.dataTransfer!.files]).then((given) =>
          this.attachFiles(target, given),
        );
      },
      { signal },
    );

    canvas.addEventListener(
      'dblclick',
      (event) => {
        if (this.#linking !== undefined) return;
        const world = this.#worldAt(event);
        const hit = this.#index.hitTest(world);
        const relation = this.#relationAt(world);
        if (relation !== undefined && (relation.on === 'label' || hit === undefined)) {
          this.beginEditRelation(relation.id);
          return;
        }
        if (hit !== undefined) this.beginEdit(hit);
      },
      { signal },
    );

    canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const rect = canvas.getBoundingClientRect();
        this.#viewport = zoomAt(
          this.#viewport,
          { x: event.clientX - rect.left, y: event.clientY - rect.top },
          Math.exp(-event.deltaY * 0.0015),
        );
        this.draw();
      },
      { passive: false, signal },
    );

    canvas.addEventListener(
      'keydown',
      (event) => {
        const chord = event.ctrlKey || event.metaKey;
        const key = event.key.toLowerCase();
        // Ctrl+Y and Ctrl+Shift+Z both redo: the first is Windows', the second
        // everyone else's, and MindManager users reach for either.
        if (chord && (key === 'y' || (key === 'z' && event.shiftKey))) {
          event.preventDefault();
          this.redo();
          return;
        }
        if (chord && key === 'z') {
          event.preventDefault();
          this.undo();
          return;
        }
        // Escape abandons a drag in progress, which is what every other
        // drag-and-drop on the machine does.
        if (event.key === 'Escape' && this.#relinking !== undefined) {
          event.preventDefault();
          this.#relinking = undefined;
          this.#relinkPointer = undefined;
          this.#dragging = false;
          canvas.classList.remove('dragging');
          this.draw();
          return;
        }
        if (event.key === 'Escape' && this.#moving !== undefined) {
          event.preventDefault();
          this.#moving = undefined;
          this.#dropTarget = undefined;
          this.#dropPlan = undefined;
          this.#pressed = undefined;
          // End the whole gesture, not just the move. The button is still
          // down, and without this the rest of the drag would fall through to
          // panning the map.
          this.#dragging = false;
          canvas.classList.remove('dragging');
          this.draw();
          return;
        }
        const direction = ARROWS[event.key];
        // Enter, Delete, F2, Space and Tab are the map's only BARE. With Alt or
        // Ctrl they are someone else's - Alt+Enter is the panel's, Alt+Space
        // and Alt+Tab are Windows' - and taking them here added a topic where
        // Alt+Enter should have shown the panel.
        const bare = !chord && !event.altKey;
        if (this.#linking !== undefined) {
          // While linking the keys choose the other end, and do nothing else:
          // a stray Tab or letter must not add or rename a topic mid-gesture.
          if (event.key === 'Escape') {
            event.preventDefault();
            this.cancelLink();
          } else if (event.key === 'Enter' && bare) {
            event.preventDefault();
            this.#finishLink(this.#selected);
          } else if (direction !== undefined && !chord && !event.altKey) {
            event.preventDefault();
            this.#linkPointer = undefined; // the keys lead now, not the pointer
            this.#step(direction);
          }
          return;
        }
        const relation = this.selectedRelation;
        if (relation !== undefined) {
          // A selected relation takes the keys a topic would, where they mean
          // something for it: Delete removes it, F2 or Enter renames it, and
          // typing starts a new name. Escape lets go; an arrow goes back into
          // the tree at the topic it starts from.
          const typed = [...event.key].length === 1 && event.key !== ' ';
          const command =
            (event.ctrlKey || event.metaKey || event.altKey) &&
            !event.getModifierState('AltGraph');
          if ((event.key === 'Delete' || event.key === 'Backspace') && bare) {
            event.preventDefault();
            this.deleteSelection();
          } else if ((event.key === 'F2' || event.key === 'Enter') && bare) {
            event.preventDefault();
            this.beginEditRelation(relation);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            this.selectRelation(undefined);
          } else if (direction !== undefined && !chord && !event.altKey) {
            event.preventDefault();
            const from = this.#document.relations?.find((r) => r.id === relation)?.from;
            this.select(from);
          } else if (typed && !command) {
            event.preventDefault();
            this.beginEditRelation(relation, event.key);
          }
          return;
        }
        if (direction !== undefined && !chord && !event.altKey) {
          event.preventDefault();
          this.#step(direction);
          return;
        }
        // Alt+Up and Alt+Down reorder, in every layout: earlier and later in
        // the list, which is up and down on screen except across tree-down.
        // Not Alt+Left and Alt+Right, which are the browser's Back and Forward.
        if (event.altKey && !chord && (direction === 'up' || direction === 'down')) {
          event.preventDefault();
          this.shiftSelection(direction === 'up' ? -1 : 1);
          return;
        }
        if (this.#selected === undefined) return;

        // MindManager's keys. Enter adds a topic, it does not edit one - an
        // earlier comment here called Enter-to-edit "the mind-map convention",
        // and it is not: MindManager and XMind both add a topic on Enter. F2
        // edits, as it renames anything else on Windows; so does double-click,
        // and so does simply typing.
        if (event.key === 'F2' && bare) {
          event.preventDefault();
          this.beginEdit();
          return;
        }
        // Space folds and unfolds. Free to: a name never starts with a space,
        // so typing-to-edit does not need it.
        if (event.key === ' ' && bare) {
          event.preventDefault();
          this.toggleCollapse();
          return;
        }
        if (event.key === 'Enter' && bare) {
          event.preventDefault();
          this.addSibling(event.shiftKey);
          return;
        }
        if ((event.key === 'Tab' || event.key === 'Insert') && bare) {
          event.preventDefault();
          this.addChild();
          return;
        }
        if ((event.key === 'Delete' || event.key === 'Backspace') && bare) {
          event.preventDefault();
          this.deleteSelection();
          return;
        }
        // A printable character starts editing with that character. AltGr is
        // allowed - Windows reports it as Ctrl+Alt, and it types @, € and [
        // on many layouts - but a real Ctrl or Alt chord is a command. Space
        // is left alone: a name never starts with one.
        const printable = [...event.key].length === 1 && event.key !== ' ';
        const command =
          (event.ctrlKey || event.metaKey || event.altKey) &&
          !event.getModifierState('AltGraph');
        if (printable && !command) {
          event.preventDefault();
          this.beginEdit(undefined, event.key);
        }
      },
      { signal },
    );

    this.#darkQuery.addEventListener('change', () => this.draw(), { signal });
  }
}

function parentsOf(document: MaporaDocument): Set<TopicId> {
  const parents = new Set<TopicId>();
  for (const topic of document.topics)
    if (topic.parent !== null) parents.add(topic.parent);
  return parents;
}

function labelsOf(document: MaporaDocument): Map<TopicId, string> {
  // What does not show, written out - as the measure sized it.
  return new Map(
    document.topics.map((topic) => [
      topic.id,
      revealInvisible(topic.text.map((run) => run.t).join('')),
    ]),
  );
}
