/**
 * The topic panel: the selected topic's priority, progress, tags, markers and
 * note - shown, and editable.
 *
 * A thin layer of controls over `topic-edits.ts`. Every change goes through
 * `view.run`, so it is undoable with Ctrl+Z on the map, autosaved, and carried
 * into the CRDT like any edit made on the canvas.
 *
 * Built with DOM calls and `textContent` throughout, never `innerHTML`: tag
 * labels, marker labels and notes are text from files, and a map is a thing
 * people are sent.
 */
import {
  countsTicks,
  revealInvisible,
  dayFromNumber,
  dayNumber,
  formatMinutes,
  habitGoal,
  habitStreak,
  parseMinutes,
  timeGoal,
  timeSummary,
  type MaporaDocument,
  type EffectivePolicy,
  type FieldDefinition,
  type FieldId,
  type FieldValue,
  type MarkerId,
  type Operation,
  type PlainDate,
  type RelationId,
  type Rollup,
  type RollupPolicy,
  type Topic,
  type TopicId,
} from '@mapora/core';
import {
  BOUNDARY_SHAPES,
  DARK_THEME,
  LIGHT_THEME,
  PALETTE,
  TOPIC_SHAPES,
  lookOf,
  type BoundaryShape,
  type Theme,
  type TopicShape,
} from '@mapora/render';
import {
  goalControls,
  goalOf,
  showTimeGoal,
  timeGoalControls,
  timeGoalOf,
} from './goal-controls.ts';
import { markerIcon } from './marker-icon.ts';
import { timerControl } from './timer-control.ts';
import { VocabularyDialog, type VocabularySection } from './vocabulary-dialog.ts';
import { markdownTree } from './markdown.ts';
import { buildMarkdown } from './markdown-dom.ts';
import { todayLocal } from './today.ts';
import { givenFrom, type AttachMode, type GivenFile } from './attach.ts';
import {
  IMAGE_SIZES,
  attachmentName,
  sizeLabel,
  sizeNameOf,
  type ImageSize,
} from './file-kinds.ts';
import { saveCopy } from './save-copy.ts';
import {
  addBlocker,
  removeBlocker,
  setDates,
  taskSpan,
  waitsFor,
} from './gantt-model.ts';
import {
  addField,
  addTag,
  fieldSuggestions,
  findField,
  markerPalette,
  noteMarkdown,
  relabel,
  relationsOf,
  DRAWN_STYLE_KEYS,
  removeAttachment,
  removeSource,
  removeField,
  setStyle,
  removePicture,
  removeTick,
  removeTag,
  setCount,
  setDayMinutes,
  setLink,
  setTaskField,
  logMinutes,
  startTimer,
  stopTimer,
  tagSuggestions,
  toggleDay,
  addTick,
  toggleMarker,
  unlink,
  type FieldKind,
  type PaletteMarker,
} from './topic-edits.ts';

/** What the panel needs of a MapView - narrow, as for the session. */
export interface PanelView {
  readonly document: MaporaDocument;
  readonly selected: TopicId | undefined;
  readonly linking: boolean;
  /** What a topic's subtopics add up to, as the map shows it. ADR-0028. */
  rollupOf(id: TopicId): Rollup | undefined;
  /** How it takes part in roll-ups, inheritance resolved. */
  policyOf(id: TopicId): EffectivePolicy | undefined;
  run(operations: readonly Operation[]): boolean;
  focus(): void;
  goTo(id: TopicId): void;
  readonly selectedRelation: RelationId | undefined;
  beginLink(from: TopicId): Promise<RelationId | undefined>;
  cancelLink(): void;
  /** Follow `id`'s link: the host resolves where it leads. */
  followLink(id: TopicId): boolean;
  /** A topic shown from a linked map, and the link it came through; `undefined` for this map's own. */
  shownTopic(id: TopicId): { readonly topic: Topic; readonly href: string } | undefined;
  /** Open the map a shown topic is from, at that topic. */
  openShownTopic(id: TopicId): boolean;
  /** Whether topics can take pictures and attachments - see MapView. */
  readonly takesFiles: boolean;
  attachFiles(
    id: TopicId,
    given: readonly GivenFile[],
    mode?: AttachMode,
  ): Promise<readonly string[]>;
  resizePicture(id: TopicId, size: ImageSize): Promise<void>;
  readFile(name: string): Promise<Uint8Array | undefined>;
}

/** What a picture may be, for a file picker: the rest are refused after choosing anyway. */
const PICTURE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp';

/**
 * How the host lets the user choose a map to link to - its own picker, and
 * the path from where this map is. `undefined` when they cancel, or when the
 * host has said why it cannot.
 */
export interface PanelLinks {
  chooseMap(kind: 'container' | 'mmap'): Promise<string | undefined>;
}

type Child = Node | string;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; title?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props.className !== undefined) element.className = props.className;
  if (props.text !== undefined) element.textContent = props.text;
  if (props.title !== undefined) element.title = props.title;
  element.append(...children);
  return element;
}

function section(title: string, ...children: Child[]): HTMLElement {
  return el('section', {}, el('h3', { text: title }), ...children);
}

let datalistIds = 0;

export class TopicPanel {
  readonly #root: HTMLElement;
  readonly #view: PanelView;
  readonly #dark = matchMedia('(prefers-color-scheme: dark)');

  /** The topic shown - what an edit applies to, even once the selection moves on. */
  #id: TopicId | undefined;
  /** The document last shown, so a status that changed nothing changes nothing. */
  #shownDoc: MaporaDocument | undefined;

  // Controls are updated in place, and rebuilt only when what they offer
  // changes: a button replaced between a mousedown and its mouseup never
  // receives the click.
  readonly #priorityButtons: HTMLButtonElement[] = [];
  #chipsKey: string | undefined;
  #markerButtons = new Map<MarkerId, HTMLButtonElement>();
  #markersFor: { readonly legend: unknown; readonly dark: boolean } | undefined;
  #fieldsKey: string | undefined;
  /** Each field row's way of showing a new value without being rebuilt. */
  #fieldRows = new Map<string, (value: FieldValue, field: FieldDefinition) => void>();
  #relationsKey: string | undefined;
  #relationInputs = new Map<RelationId, HTMLInputElement>();
  /** The map's tags, counters and markers as a list - made the first time it is asked for. */
  #vocabulary: VocabularyDialog | undefined;
  readonly #links: PanelLinks | undefined;
  readonly #linkInput = el('input');
  readonly #linkOpen = el('button', { text: 'Open', title: 'Open it (Ctrl+Enter)' });
  readonly #linkHint = el('div', { className: 'link-hint' });

  // The picture and the attachments: files kept with the map (ADR-0020).
  readonly #pictureSection = el('section', { className: 'picture' });
  // How the topic looks: presentation only (ADR-0024).
  readonly #styleSection = el('section', { className: 'style' });
  readonly #fills = el('div', { className: 'swatches' });
  readonly #texts = el('div', { className: 'swatches' });
  readonly #branches = el('div', { className: 'swatches' });
  readonly #shapes = el('div', { className: 'shapes' });
  readonly #boundaryShapes = el('div', { className: 'shapes' });
  readonly #boundaryColours = el('div', { className: 'swatches' });
  readonly #bold = el('button', { text: 'Bold', title: 'Bold name' });
  readonly #callout = el('button', {
    text: 'Callout',
    title:
      'Show this topic as a callout on its parent - a remark beside it, joined by a dashed line',
  });
  readonly #clearStyle = el('button', {
    text: 'Clear style',
    title: 'Back to how topics look by default',
  });
  readonly #pictureSizes = el('div', { className: 'picture-sizes' });
  readonly #pictureAdd = el('button', {
    text: 'Add a picture…',
    title: 'Show a picture on this topic - or drop one on it, or paste one',
  });
  readonly #pictureRemove = el('button', {
    text: 'Remove',
    title: "Take the picture off this topic (its file stays in the map's folder)",
  });
  readonly #pictureInput = el('input');
  // The project's files an agent wrote this topic from (ADR-0035). The app
  // cannot see the project, so it says when each was checked, not whether it changed.
  readonly #sourcesSection = el('section', { className: 'attachments' });
  readonly #sourceList = el('ul', { className: 'attachment-list' });
  readonly #attachmentsSection = el('section', { className: 'attachments' });
  readonly #attachmentList = el('ul', { className: 'attachment-list' });
  readonly #attachButton = el('button', {
    text: 'Attach files…',
    title: 'Keep files with this topic - or drop them on it',
  });
  readonly #attachInput = el('input');
  readonly #fileHint = el('div', { className: 'link-hint' });

  // A topic shown from a linked map: read here, changed there.
  readonly #elsewherePane = el('div', { className: 'elsewhere-pane' });
  readonly #elsewhereTitle = el('h2', { className: 'panel-topic' });
  readonly #elsewhereFrom = el('p', { className: 'panel-empty' });
  readonly #elsewhereNote = el('div', { className: 'md-preview' });
  readonly #elsewhereOpen = el('button', {
    text: 'Open there',
    title: 'Open the map this topic is in, at this topic, to change it',
  });

  readonly #empty = el('p', {
    className: 'panel-empty',
    text: 'Select a topic to see its details.',
  });
  readonly #body = el('div', { className: 'panel-body' });
  readonly #title = el('h2', { className: 'panel-topic' });
  readonly #priority = el('div', { className: 'priority' });
  readonly #progress = el('input');
  readonly #progressValue = el('span', { className: 'progress-value' });
  readonly #progressClear = el('button', { text: 'Clear', title: 'Remove the progress' });
  /** What its subtopics add up to, when they do. */
  readonly #rolled = el('p', { className: 'rollup' });
  /** How it takes part in roll-ups. */
  readonly #rollupPolicy = el('select');
  // A task's dates, and what it waits for: the Gantt chart's rows and arrows.
  readonly #start = el('input');
  readonly #due = el('input');
  readonly #datesClear = el('button', { text: 'Clear', title: 'Remove both dates' });
  readonly #waits = el('ul', { className: 'attachment-list' });
  readonly #waitFor = el('select');
  readonly #chips = el('div', { className: 'chips' });
  readonly #tagInput = el('input');
  readonly #tagOptions = el('datalist');
  readonly #markers = el('div', { className: 'markers' });
  readonly #relations = el('div', { className: 'relations' });
  readonly #fields = el('div', { className: 'field-rows' });
  readonly #fieldInput = el('input');
  readonly #fieldOptions = el('datalist');
  readonly #fieldKind = el('select');
  readonly #fieldAdd = el('button', { text: 'Add' });
  /** A new habit's goal: so many times a day, week, month or year. */
  readonly #fieldGoal = el('div', { className: 'field-goal' });
  readonly #goalTimes = el('input');
  readonly #goalPer = el('select');
  /** A new time field's goal: so long a day, week, month or year - or none. */
  readonly #timeGoal = el('div', { className: 'field-goal' });
  readonly #timeAmount = el('input');
  readonly #timePer = el('select');
  readonly #linkButton = el('button', { className: 'link' });

  // A selected relation, shown in place of a topic.
  #relationId: RelationId | undefined;
  readonly #linkPane = el('div', { className: 'link-pane' });
  readonly #linkFrom = el('button', { className: 'other' });
  readonly #linkTo = el('button', { className: 'other' });
  readonly #linkLabel = el('input');
  readonly #linkDelete = el('button', {
    text: 'Delete link',
    title: 'Delete this link (Delete)',
  });

  constructor(root: HTMLElement, view: PanelView, links?: PanelLinks) {
    this.#root = root;
    this.#view = view;
    this.#links = links;
    this.#build();
    this.#dark.addEventListener('change', () => this.update(true));
    this.update();
  }

  get visible(): boolean {
    return !this.#root.hidden;
  }

  set visible(visible: boolean) {
    this.#root.hidden = !visible;
    if (visible) this.update(true);
  }

  /** The cursor in a relation's name, all of it selected to type over. */
  editRelation(id: RelationId): void {
    this.update(true);
    const input = this.#relationInputs.get(id);
    input?.focus();
    input?.select();
  }

  /**
   * The map's tags, counters and habits, and markers, to rename, join or
   * delete across every topic - opened at `section`.
   */
  manageVocabulary(section?: VocabularySection): void {
    this.#vocabulary ??= new VocabularyDialog(this.#view, () => this.#theme());
    this.#vocabulary.open(section);
  }

  /**
   * Show the current selection. Hosts call this on every MapView status, so it
   * returns at once when neither the selection nor the document changed.
   */
  update(force = false): void {
    this.#linkButton.textContent = this.#view.linking
      ? 'Cancel linking (Esc)'
      : 'Link to another topic…';
    // While a link is being made the selection moves with the keys to choose
    // its other end; the panel stays on the topic the link starts from.
    const id = this.#view.linking ? this.#id : this.#view.selected;
    const relationId = this.#view.linking ? undefined : this.#view.selectedRelation;
    if (id !== this.#id || relationId !== this.#relationId) {
      this.#id = id;
      this.#relationId = relationId;
    } else if (!force && this.#view.document === this.#shownDoc) {
      return;
    }
    if (this.#root.hidden) return;
    this.#shownDoc = this.#view.document;

    const relation =
      relationId === undefined
        ? undefined
        : this.#view.document.relations?.find((r) => r.id === relationId);
    this.#linkPane.hidden = relation === undefined;
    if (relation !== undefined) {
      this.#elsewherePane.hidden = true;
      this.#empty.hidden = true;
      this.#body.hidden = true;
      this.#renderLinkPane(relation);
      return;
    }

    const shown = id === undefined ? undefined : this.#view.shownTopic(id);
    this.#elsewherePane.hidden = shown === undefined;
    if (shown !== undefined) {
      this.#empty.hidden = true;
      this.#body.hidden = true;
      this.#renderElsewhere(shown.topic, shown.href);
      return;
    }

    const topic = this.#topic();
    this.#empty.hidden = topic !== undefined;
    this.#body.hidden = topic === undefined;
    if (topic === undefined) return;

    this.#title.textContent =
      revealInvisible(topic.text.map((run) => run.t).join('')) || 'Untitled';
    this.#renderPriority(topic);
    this.#renderProgress(topic);
    this.#renderDates(topic);
    this.#renderTags(topic);
    this.#renderMarkers(topic);
    this.#renderFields(topic);
    this.#renderRelations(topic);
    if (document.activeElement !== this.#linkInput) {
      this.#linkInput.value = topic.link?.href ?? '';
      this.#linkHint.textContent = '';
    }
    this.#linkOpen.disabled = topic.link === undefined;
    this.#renderStyle(topic);
    this.#renderPicture(topic);
    this.#renderAttachments(topic);
    this.#renderSources(topic);
  }

  /** Bring the selected topic's attachments into view - a click on its paperclip. */
  revealAttachments(): void {
    this.update(true);
    if (this.#attachmentsSection.hidden) return;
    this.#attachmentsSection.scrollIntoView({ block: 'nearest' });
    this.#attachmentList.querySelector('button')?.focus();
  }

  #topic(): Topic | undefined {
    const id = this.#id;
    return id === undefined
      ? undefined
      : this.#view.document.topics.find((t) => t.id === id);
  }

  #theme(): Theme {
    return this.#dark.matches ? DARK_THEME : LIGHT_THEME;
  }

  /** Run a batch; hand the keyboard back to the map unless the control wants it. */
  #run(operations: Operation[], refocus: boolean): void {
    if (operations.length > 0) this.#view.run(operations);
    if (refocus) this.#view.focus();
  }

  #build(): void {
    for (const value of [undefined, 1, 2, 3, 4, 5] as const) {
      const button = el('button', {
        text: value === undefined ? '–' : String(value),
        title: value === undefined ? 'No priority' : `Priority ${value}`,
      });
      button.addEventListener('click', () => {
        const topic = this.#topic();
        if (topic !== undefined) this.#run(setTaskField(topic, 'priority', value), true);
      });
      this.#priorityButtons.push(button);
    }
    this.#priority.append(...this.#priorityButtons);

    for (const [value, label] of [
      ['inherit', 'as its parent does'],
      ['aggregate', 'add up its subtopics'],
      ['leaf', 'its own progress and dates'],
      ['exclude', 'leave it out of the totals above'],
    ] as const) {
      const option = el('option', { text: label });
      option.value = value;
      this.#rollupPolicy.append(option);
    }
    this.#rollupPolicy.title =
      "How this topic's progress and dates take part in roll-ups: what its subtopics add up to, its own, or left out of the totals above it";
    this.#rollupPolicy.addEventListener('change', () => {
      const topic = this.#topic();
      const policy = this.#rollupPolicy.value as RollupPolicy;
      if (topic !== undefined && (topic.rollup ?? 'inherit') !== policy) {
        this.#run([{ op: 'patchTopic', id: topic.id, patch: { rollup: policy } }], false);
      }
    });
    this.#progress.type = 'range';
    this.#progress.min = '0';
    this.#progress.max = '100';
    this.#progress.step = '5';
    this.#progress.setAttribute('aria-label', 'Progress');
    // `input` while dragging only moves the number; `change`, on release,
    // commits - one undo step per drag, not one per pixel.
    this.#progress.addEventListener('input', () => {
      this.#progressValue.textContent = `${this.#progress.value}%`;
    });
    this.#progress.addEventListener('change', () => {
      const topic = this.#topic();
      if (topic !== undefined) {
        this.#run(setTaskField(topic, 'progress', Number(this.#progress.value)), false);
      }
    });
    this.#progressClear.addEventListener('click', () => {
      const topic = this.#topic();
      if (topic !== undefined)
        this.#run(setTaskField(topic, 'progress', undefined), true);
    });

    this.#tagOptions.id = `cp-tag-options-${++datalistIds}`;
    this.#tagInput.setAttribute('list', this.#tagOptions.id);
    this.#tagInput.placeholder = 'Add a tag…';
    this.#tagInput.setAttribute('aria-label', 'Add a tag');
    const addTyped = (): void => {
      const topic = this.#topic();
      const label = this.#tagInput.value;
      this.#tagInput.value = '';
      // Focus stays here, for the next tag.
      if (topic !== undefined)
        this.#run(addTag(this.#view.document, topic, label), false);
    };
    this.#tagInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        addTyped();
      } else if (event.key === 'Escape') {
        this.#tagInput.value = '';
        this.#view.focus();
      }
    });
    // Picking a suggestion from the list is choosing it; no Enter needed.
    this.#tagInput.addEventListener('input', (event) => {
      if ((event as InputEvent).inputType === 'insertReplacementText') addTyped();
    });

    this.#linkButton.addEventListener('click', () => {
      if (this.#view.linking) {
        this.#view.cancelLink();
        return;
      }
      const from = this.#id;
      if (from === undefined) return;
      void this.#view.beginLink(from).then((made) => {
        // Made: straight into naming it, the way a new topic opens for typing.
        if (made !== undefined) this.editRelation(made);
      });
    });

    this.#body.append(
      this.#title,
      section('Priority', this.#priority),
      el(
        'section',
        {},
        el('h3', {}, 'Progress ', this.#progressValue),
        el('div', { className: 'progress' }, this.#progress, this.#progressClear),
        this.#rolled,
        el('label', { className: 'rollup-policy' }, 'Roll-up ', this.#rollupPolicy),
      ),
      this.#buildDates(),
      this.#managed(
        'Tags',
        'tags',
        "Rename, join or delete this map's tags",
        this.#chips,
        this.#tagInput,
        this.#tagOptions,
      ),
      this.#managed(
        'Markers',
        'markers',
        "Say what this map's markers mean, or delete them",
        this.#markers,
      ),
      this.#managed(
        'Counters, habits & time',
        'fields',
        "Rename or delete this map's counters, habits and time fields, or change their goals",
        this.#fields,
        el(
          'div',
          { className: 'field-add' },
          this.#fieldInput,
          this.#fieldKind,
          this.#fieldAdd,
          this.#fieldOptions,
        ),
        this.#fieldGoal,
        this.#timeGoal,
      ),
      section('Relations', this.#relations, this.#linkButton),
      this.#buildOpens(),
      this.#buildStyle(),
      this.#buildPicture(),
      this.#buildAttachments(),
      this.#sourcesSection,
    );
    this.#sourcesSection.append(el('h3', { text: 'Sources' }), this.#sourceList);
    this.#buildLinkPane();
    this.#buildFields();
    this.#elsewherePane.hidden = true;
    this.#elsewherePane.append(
      this.#elsewhereTitle,
      this.#elsewhereFrom,
      this.#elsewhereNote,
      this.#elsewhereOpen,
    );
    this.#elsewhereOpen.addEventListener('click', () => {
      const id = this.#id;
      if (id !== undefined) this.#view.openShownTopic(id);
    });
    this.#root.replaceChildren(
      this.#empty,
      this.#body,
      this.#linkPane,
      this.#elsewherePane,
    );
  }

  /**
   * Where the topic leads: another map, by its path from this one, or a web
   * page. Typed, or chosen with the host's picker; opened with Open, a click
   * on the topic's ↗, or Ctrl+Enter.
   */
  #buildOpens(): HTMLElement {
    const input = this.#linkInput;
    input.placeholder = 'Another map, or https://…';
    input.setAttribute('aria-label', 'Where this topic leads');
    const commit = (): void => {
      const topic = this.#topic();
      if (topic === undefined) return;
      const result = setLink(topic, input.value);
      if ('problem' in result) {
        this.#linkHint.textContent = result.problem;
        return;
      }
      this.#linkHint.textContent = '';
      this.#run(result.operations, false);
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
      } else if (event.key === 'Escape') {
        input.value = this.#topic()?.link?.href ?? '';
        this.#linkHint.textContent = '';
        this.#view.focus();
      }
    });
    this.#linkOpen.addEventListener('click', () => {
      const id = this.#id;
      if (id !== undefined) this.#view.followLink(id);
    });
    const choices: HTMLElement[] = [];
    if (this.#links !== undefined) {
      const links = this.#links;
      for (const [kind, text, title] of [
        ['container', 'Choose a map…', 'Link to a Mapora map folder'],
        ['mmap', 'Choose a .mmap…', 'Link to a MindManager map'],
      ] as const) {
        const button = el('button', { text, title });
        button.addEventListener('click', () => {
          void links.chooseMap(kind).then((href) => {
            const topic = this.#topic();
            if (href === undefined || topic === undefined) return;
            const result = setLink(topic, href);
            if ('operations' in result) this.#run(result.operations, true);
          });
        });
        choices.push(button);
      }
    }
    return el(
      'section',
      {},
      el('h3', { text: 'Opens' }),
      el('div', { className: 'link-row' }, input, this.#linkOpen),
      this.#linkHint,
      el('div', { className: 'link-choices' }, ...choices),
    );
  }

  /** Start and due dates, and the tasks this one waits for. */
  #buildDates(): HTMLElement {
    const label = (text: string, input: HTMLInputElement) => {
      input.type = 'date';
      input.setAttribute('aria-label', `${text} date`);
      return el('label', { className: 'date-field' }, el('span', { text }), input);
    };
    const commit = (): void => {
      const topic = this.#topic();
      if (topic === undefined) return;
      const start =
        this.#start.value === '' ? undefined : (this.#start.value as PlainDate);
      const due = this.#due.value === '' ? undefined : (this.#due.value as PlainDate);
      this.#run(setDates(topic, start, due), false);
    };
    this.#start.addEventListener('change', commit);
    this.#due.addEventListener('change', commit);
    this.#datesClear.addEventListener('click', () => {
      const topic = this.#topic();
      if (topic !== undefined) this.#run(setDates(topic, undefined, undefined), true);
    });
    this.#waitFor.setAttribute('aria-label', 'Wait for another task');
    this.#waitFor.addEventListener('change', () => {
      const topic = this.#topic();
      const blocker = this.#waitFor.value as TopicId;
      this.#waitFor.value = '';
      if (topic === undefined || blocker === '') return;
      this.#run(addBlocker(this.#view.document, topic, blocker), false);
    });
    return el(
      'section',
      { className: 'dates' },
      el('h3', { text: 'Dates' }),
      el(
        'div',
        { className: 'date-row' },
        label('Start', this.#start),
        label('Due', this.#due),
        this.#datesClear,
      ),
      el('h3', { text: 'Waits for' }),
      this.#waits,
      this.#waitFor,
    );
  }

  #renderDates(topic: Topic): void {
    if (document.activeElement !== this.#start)
      this.#start.value = topic.task?.start ?? '';
    if (document.activeElement !== this.#due) this.#due.value = topic.task?.due ?? '';
    this.#datesClear.disabled =
      topic.task?.start === undefined && topic.task?.due === undefined;

    const doc = this.#view.document;
    const name = (id: TopicId) =>
      doc.topics
        .find((t) => t.id === id)
        ?.text.map((run) => run.t)
        .join('') || 'Untitled';
    const blockers = topic.task?.blockedBy ?? [];
    this.#waits.replaceChildren(
      ...blockers.map((blocker) => {
        const remove = el('button', {
          text: '✕',
          title: `Stop waiting for ${name(blocker)}`,
        });
        remove.setAttribute('aria-label', `Stop waiting for ${name(blocker)}`);
        remove.addEventListener('click', () => {
          const now = this.#topic();
          if (now !== undefined) this.#run(removeBlocker(now, blocker), false);
        });
        return el(
          'li',
          {},
          el('span', { className: 'attachment-name', text: name(blocker) }),
          remove,
        );
      }),
    );
    this.#waits.hidden = blockers.length === 0;
    // Only dated tasks: an arrow needs a bar at each end. Never one that
    // already waits for this one - that would go round in a circle.
    const choices = doc.topics
      .filter(
        (t) =>
          t.id !== topic.id &&
          !blockers.includes(t.id) &&
          taskSpan(t.task) !== undefined &&
          !waitsFor(doc, t.id, topic.id),
      )
      .map((t) => ({ id: t.id, label: name(t.id) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const first = el('option', {
      text: choices.length === 0 ? 'No dated task to wait for' : 'Wait for…',
    });
    first.value = '';
    this.#waitFor.replaceChildren(
      first,
      ...choices.map((choice) => {
        const option = el('option', { text: choice.label });
        option.value = choice.id;
        return option;
      }),
    );
    this.#waitFor.disabled = choices.length === 0;
  }

  /** Fill, text and branch colours, shape and weight - the controls built once, pressed per topic. */
  #buildStyle(): HTMLElement {
    const styleOf = (changes: Readonly<Record<string, unknown>>) => {
      const topic = this.#topic();
      if (topic !== undefined) this.#run(setStyle(topic, changes), false);
    };
    const swatches = (
      row: HTMLElement,
      key: string,
      none: string,
      colours: readonly string[],
    ) => {
      const off = el('button', { className: 'swatch swatch-none', title: none });
      off.setAttribute('aria-label', none);
      off.dataset['value'] = '';
      off.addEventListener('click', () => styleOf({ [key]: undefined }));
      row.append(off);
      for (const colour of colours) {
        const swatch = el('button', { className: 'swatch', title: colour });
        swatch.style.background = colour;
        swatch.setAttribute('aria-label', `${key} ${colour}`);
        swatch.dataset['value'] = colour;
        swatch.addEventListener('click', () => styleOf({ [key]: colour }));
        row.append(swatch);
      }
    };
    swatches(this.#fills, 'fill', 'No fill of its own', PALETTE);
    swatches(
      this.#texts,
      'text',
      'Text colour chosen to read on the fill',
      PALETTE.slice(6),
    );
    swatches(
      this.#branches,
      'branch',
      'Branch colour from the topic above',
      PALETTE.slice(6),
    );
    const SHAPE_NAMES: Record<TopicShape, string> = {
      rounded: 'Rounded',
      rectangle: 'Square',
      capsule: 'Capsule',
      underline: 'Underline',
      none: 'Text only',
    };
    for (const shape of TOPIC_SHAPES) {
      const button = el('button', {
        text: SHAPE_NAMES[shape],
        title: `Draw the topic: ${SHAPE_NAMES[shape].toLowerCase()}`,
      });
      button.dataset['value'] = shape;
      button.addEventListener('click', () =>
        styleOf({ shape: shape === 'rounded' ? undefined : shape }),
      );
      this.#shapes.append(button);
    }
    // A boundary round the topic and everything under it.
    const BOUNDARY_NAMES: Record<BoundaryShape | 'none', string> = {
      none: 'None',
      rounded: 'Rounded',
      rectangle: 'Square',
      wavy: 'Wavy',
    };
    for (const shape of ['none', ...BOUNDARY_SHAPES] as const) {
      const button = el('button', {
        text: BOUNDARY_NAMES[shape],
        title:
          shape === 'none'
            ? 'No boundary'
            : `A ${BOUNDARY_NAMES[shape].toLowerCase()} boundary round this branch`,
      });
      button.dataset['value'] = shape;
      button.addEventListener('click', () => {
        const topic = this.#topic();
        if (topic === undefined) return;
        const colour = lookOf(topic).boundary?.colour ?? '#2563eb';
        styleOf({ boundary: shape === 'none' ? undefined : { shape, colour } });
      });
      this.#boundaryShapes.append(button);
    }
    for (const colour of PALETTE.slice(6)) {
      const swatch = el('button', { className: 'swatch', title: colour });
      swatch.style.background = colour;
      swatch.setAttribute('aria-label', `boundary ${colour}`);
      swatch.dataset['value'] = colour;
      swatch.addEventListener('click', () => {
        const topic = this.#topic();
        if (topic === undefined) return;
        styleOf({
          boundary: { shape: lookOf(topic).boundary?.shape ?? 'rounded', colour },
        });
      });
      this.#boundaryColours.append(swatch);
    }
    this.#bold.addEventListener('click', () => {
      const topic = this.#topic();
      if (topic !== undefined) styleOf({ bold: lookOf(topic).bold ? undefined : true });
    });
    this.#callout.addEventListener('click', () => {
      const topic = this.#topic();
      if (topic !== undefined)
        styleOf({ callout: lookOf(topic).callout ? undefined : true });
    });
    this.#clearStyle.addEventListener('click', () => {
      styleOf(Object.fromEntries(DRAWN_STYLE_KEYS.map((key) => [key, undefined])));
    });
    const row = (label: string, ...children: Child[]) =>
      el(
        'div',
        { className: 'style-row' },
        el('span', { className: 'style-label', text: label }),
        ...children,
      );
    this.#styleSection.append(
      el('h3', { text: 'Style' }),
      row('Fill', this.#fills),
      row('Text', this.#texts),
      row('Branch', this.#branches),
      row('Shape', this.#shapes),
      row('Boundary', this.#boundaryShapes),
      row('', this.#boundaryColours),
      el(
        'div',
        { className: 'link-choices' },
        this.#bold,
        this.#callout,
        this.#clearStyle,
      ),
    );
    return this.#styleSection;
  }

  #renderStyle(topic: Topic): void {
    const look = lookOf(topic);
    const press = (row: HTMLElement, value: string) => {
      for (const button of row.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset['value'] === value));
      }
    };
    press(this.#fills, look.fill ?? '');
    press(this.#texts, look.text ?? '');
    press(
      this.#branches,
      ((topic.style as Record<string, unknown> | undefined)?.['branch'] as
        string | undefined) ?? '',
    );
    press(this.#shapes, look.shape);
    press(this.#boundaryShapes, look.boundary?.shape ?? 'none');
    press(this.#boundaryColours, look.boundary?.colour ?? '');
    this.#boundaryColours.hidden = look.boundary === undefined;
    this.#bold.setAttribute('aria-pressed', String(look.bold));
    this.#callout.setAttribute('aria-pressed', String(look.callout));
    // The central topic is no topic's remark.
    this.#callout.disabled = topic.parent === null;
  }

  /** Give the selected topic files from a picker, and say why any were not taken. */
  #attach(files: FileList | null, mode: AttachMode): void {
    const id = this.#id;
    const chosen = [...(files ?? [])];
    if (id === undefined || chosen.length === 0) return;
    this.#fileHint.textContent = '';
    void givenFrom(chosen)
      .then((given) => this.#view.attachFiles(id, given, mode))
      .then((refused) => {
        this.#fileHint.textContent = refused.join(' ');
      })
      .catch((error: unknown) => {
        this.#fileHint.textContent = `That did not work: ${String(error)}`;
      });
  }

  /** The topic's picture: added, sized, replaced or taken off. */
  #buildPicture(): HTMLElement {
    const input = this.#pictureInput;
    input.type = 'file';
    input.accept = PICTURE_ACCEPT;
    input.hidden = true;
    input.addEventListener('change', () => {
      this.#attach(input.files, 'picture');
      input.value = '';
    });
    this.#pictureAdd.addEventListener('click', () => input.click());
    this.#pictureRemove.addEventListener('click', () => {
      const topic = this.#topic();
      if (topic !== undefined) this.#run(removePicture(topic), true);
    });
    for (const size of Object.keys(IMAGE_SIZES) as ImageSize[]) {
      const button = el('button', {
        text: size[0]!.toUpperCase() + size.slice(1),
        title: `Show it ${size}: at most ${IMAGE_SIZES[size]} wide or tall`,
      });
      button.dataset['size'] = size;
      button.addEventListener('click', () => {
        const id = this.#id;
        if (id !== undefined) void this.#view.resizePicture(id, size);
      });
      this.#pictureSizes.append(button);
    }
    this.#pictureSection.append(
      el('h3', { text: 'Picture' }),
      this.#pictureSizes,
      el('div', { className: 'link-choices' }, this.#pictureAdd, this.#pictureRemove),
      input,
    );
    return this.#pictureSection;
  }

  /** The topic's attachments: listed, saved as a copy, added, taken off. */
  #buildAttachments(): HTMLElement {
    const input = this.#attachInput;
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    input.addEventListener('change', () => {
      this.#attach(input.files, 'attachment');
      input.value = '';
    });
    this.#attachButton.addEventListener('click', () => input.click());
    this.#attachmentsSection.append(
      el('h3', { text: 'Attachments' }),
      this.#attachmentList,
      el('div', { className: 'link-choices' }, this.#attachButton),
      this.#fileHint,
      input,
    );
    return this.#attachmentsSection;
  }

  #renderPicture(topic: Topic): void {
    this.#pictureSection.hidden = !this.#view.takesFiles;
    const image = topic.image;
    this.#pictureSizes.hidden = image === undefined;
    this.#pictureRemove.hidden = image === undefined;
    this.#pictureAdd.textContent = image === undefined ? 'Add a picture…' : 'Replace…';
    const current =
      image === undefined ? undefined : sizeNameOf(image.width, image.height);
    for (const button of this.#pictureSizes.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset['size'] === current));
    }
  }

  #renderSources(topic: Topic): void {
    const list = topic.sources ?? [];
    this.#sourcesSection.hidden = list.length === 0;
    this.#sourceList.replaceChildren(
      ...list.map((source, index) => {
        const path = revealInvisible(source.path);
        const day = source.checkedAt.slice(0, 10);
        const remove = el('button', {
          text: '✕',
          title: `Take ${path} off this topic's sources`,
        });
        remove.setAttribute('aria-label', `Remove source ${path}`);
        remove.addEventListener('click', () => {
          const now = this.#topic();
          if (now !== undefined) this.#run(removeSource(now, index), false);
        });
        return el(
          'li',
          { className: 'source' },
          el('span', { className: 'attachment-name', text: path, title: path }),
          el('span', { className: 'attachment-size', text: `checked ${day}` }),
          remove,
        );
      }),
    );
  }

  #renderAttachments(topic: Topic): void {
    this.#attachmentsSection.hidden = !this.#view.takesFiles;
    const list = topic.attachments ?? [];
    const rows = list.map((stored, index) => {
      // A name from a map someone sent: shown and saved without what does not show.
      const attachment = { ...stored, name: attachmentName(stored.name) ?? 'file' };
      const save = el('button', {
        text: 'Save a copy…',
        title: `Save a copy of ${attachment.name} - it is not opened here`,
      });
      save.addEventListener('click', () => {
        void this.#view
          .readFile(attachment.sha256)
          .then((bytes) => {
            if (bytes === undefined) {
              this.#fileHint.textContent = `"${attachment.name}" is missing from this map's folder.`;
              return;
            }
            return saveCopy(attachment.name, bytes);
          })
          .catch((error: unknown) => {
            this.#fileHint.textContent = `That did not work: ${String(error)}`;
          });
      });
      const remove = el('button', {
        text: '✕',
        title: `Take ${attachment.name} off this topic (its file stays in the map's folder)`,
      });
      remove.setAttribute('aria-label', `Remove ${attachment.name}`);
      remove.addEventListener('click', () => {
        const now = this.#topic();
        if (now !== undefined) this.#run(removeAttachment(now, index), false);
      });
      return el(
        'li',
        {},
        el('span', {
          className: 'attachment-name',
          text: attachment.name,
          title: attachment.type,
        }),
        el('span', { className: 'attachment-size', text: sizeLabel(attachment.size) }),
        save,
        remove,
      );
    });
    this.#attachmentList.replaceChildren(...rows);
    this.#attachmentList.hidden = rows.length === 0;
  }

  /**
   * A topic shown from a linked map: its name and its note, to read - and
   * how to change it, which is in its own map.
   */
  #renderElsewhere(topic: Topic, href: string): void {
    this.#elsewhereTitle.textContent =
      revealInvisible(topic.text.map((run) => run.t).join('')) || 'Untitled';
    this.#elsewhereFrom.textContent = `Shown from “${href}”, to read. To change it, open it there.`;
    const note = noteMarkdown(topic);
    this.#elsewhereNote.hidden = note.trim() === '';
    this.#elsewhereNote.replaceChildren(...buildMarkdown(markdownTree(note)));
  }

  /** A section whose heading has "Manage…" beside it: the whole map's list of these. */
  #managed(
    title: string,
    part: VocabularySection,
    tooltip: string,
    ...children: Child[]
  ): HTMLElement {
    const manage = el('button', { text: 'Manage…', title: tooltip });
    manage.addEventListener('click', () => this.manageVocabulary(part));
    return el(
      'section',
      {},
      el('div', { className: 'section-head' }, el('h3', { text: title }), manage),
      ...children,
    );
  }

  #renderPriority(topic: Topic): void {
    const current = topic.task?.priority;
    const theme = this.#theme();
    this.#priorityButtons.forEach((button, value) => {
      const pressed = (current ?? 0) === value;
      button.setAttribute('aria-pressed', String(pressed));
      // The badge's own colour, so the panel and the map agree.
      const colour = pressed && value > 0 ? theme.priority[value - 1] : undefined;
      button.style.background = colour ?? '';
      button.style.borderColor = colour ?? '';
      button.style.color = colour !== undefined ? theme.priorityText : '';
    });
  }

  #renderProgress(topic: Topic): void {
    const progress = topic.task?.progress;
    this.#progress.value = String(progress ?? 0);
    this.#progressClear.disabled = progress === undefined;
    // What its subtopics add up to stands beside its own, never over it.
    const rollup = this.#view.rollupOf(topic.id);
    const policy = this.#view.policyOf(topic.id);
    const rolled = rollup !== undefined && policy !== 'leaf';
    const own = progress === undefined ? 'not set' : `${progress}%`;
    const rolledProgress = rolled && rollup.progress !== undefined;
    this.#progressValue.textContent = rolledProgress
      ? `${Math.round(rollup.progress!)}% rolled up`
      : own;
    this.#progress.title = rolledProgress
      ? `Its own progress: ${own} - the map shows what its subtopics add up to`
      : '';
    const span = (a?: string, b?: string) =>
      a !== undefined && b !== undefined
        ? `${a} to ${b}`
        : a !== undefined
          ? `from ${a}`
          : b !== undefined
            ? `due ${b}`
            : '';
    this.#rolled.hidden = !rolled;
    this.#rolled.textContent = !rolled
      ? ''
      : [
          rollup.progress !== undefined
            ? `${rollup.done} of ${rollup.counted} subtopic${rollup.counted === 1 ? '' : 's'} done`
            : '',
          span(rollup.start, rollup.due),
          rollup.minutes !== undefined
            ? `${formatMinutes(rollup.minutes, true)} this week, under it and on it`
            : '',
          progress !== undefined ? `its own: ${progress}%` : '',
        ]
          .filter((part) => part !== '')
          .join(' · ');
    this.#rollupPolicy.value = topic.rollup ?? 'inherit';
  }

  #renderTags(topic: Topic): void {
    const labels = this.#view.document.tags ?? {};
    const key = JSON.stringify((topic.tags ?? []).map((id) => [id, labels[id]?.label]));
    if (key !== this.#chipsKey) {
      this.#chipsKey = key;
      this.#chips.replaceChildren(
        ...(topic.tags ?? []).map((id) => {
          const label = labels[id]?.label ?? id;
          const remove = el('button', { text: '×', title: `Remove “${label}”` });
          remove.setAttribute('aria-label', `Remove tag ${label}`);
          remove.addEventListener('click', () => {
            const now = this.#topic();
            if (now !== undefined) this.#run(removeTag(now, id), true);
          });
          return el('span', { className: 'chip' }, el('span', { text: label }), remove);
        }),
      );
    }
    this.#tagOptions.replaceChildren(
      ...tagSuggestions(this.#view.document, topic).map((label) => {
        const option = document.createElement('option');
        option.value = label;
        return option;
      }),
    );
  }

  #renderMarkers(topic: Topic): void {
    // The palette depends on the legend - which flags the map already has -
    // and the icons on the theme. Neither changes when a marker goes on.
    const legend = this.#view.document.legend?.markers;
    const dark = this.#dark.matches;
    const built = this.#markersFor;
    if (built === undefined || built.legend !== legend || built.dark !== dark) {
      this.#markersFor = { legend, dark };
      this.#markerButtons = new Map();
      const groups = new Map<string, HTMLElement>();
      for (const marker of markerPalette(this.#view.document)) {
        let group = groups.get(marker.group);
        if (group === undefined) {
          group = el('div', { className: 'marker-group' });
          group.setAttribute('aria-label', marker.group);
          groups.set(marker.group, group);
        }
        const button = this.#markerButton(marker);
        this.#markerButtons.set(marker.id, button);
        group.append(button);
      }
      this.#markers.replaceChildren(...groups.values());
    }
    const carried = new Set<string>(topic.markers ?? []);
    for (const [id, button] of this.#markerButtons) {
      button.setAttribute('aria-pressed', String(carried.has(id)));
    }
  }

  #markerButton(marker: PaletteMarker): HTMLButtonElement {
    const button = el('button', { title: marker.entry.label });
    button.setAttribute('aria-label', marker.entry.label);
    if (marker.shape === undefined) {
      button.className = 'marker-text';
      button.textContent = marker.entry.label;
    } else {
      button.append(markerIcon(marker.shape, this.#theme()));
    }
    button.addEventListener('click', () => {
      const now = this.#topic();
      if (now !== undefined) this.#run(toggleMarker(now, marker), true);
    });
    return button;
  }

  #buildFields(): void {
    this.#fieldOptions.id = `cp-field-options-${++datalistIds}`;
    this.#fieldInput.setAttribute('list', this.#fieldOptions.id);
    this.#fieldInput.placeholder = 'Push-ups, Run, Spanish…';
    this.#fieldInput.setAttribute(
      'aria-label',
      'Name of a counter, habit or time field to add',
    );
    this.#fieldKind.setAttribute('aria-label', 'What it is');
    for (const [value, label] of [
      ['counter', 'Counter'],
      ['habit', 'Habit'],
      ['time', 'Time'],
    ] as const) {
      const option = el('option', { text: label });
      option.value = value;
      this.#fieldKind.append(option);
    }
    goalControls(this.#goalTimes, this.#goalPer, 'the new habit');
    this.#fieldGoal.append(
      el('span', { text: 'Goal' }),
      this.#goalTimes,
      el('span', { text: '×' }),
      this.#goalPer,
    );
    timeGoalControls(this.#timeAmount, this.#timePer, 'the new time field');
    this.#timeGoal.append(el('span', { text: 'Goal' }), this.#timeAmount, this.#timePer);
    const showGoal = (): void => {
      this.#fieldGoal.hidden = this.#fieldKind.value !== 'habit';
      this.#timeGoal.hidden = this.#fieldKind.value !== 'time';
    };
    this.#fieldKind.addEventListener('change', showGoal);
    showGoal();
    const lock = (locked: boolean): void => {
      for (const control of [
        this.#fieldKind,
        this.#goalTimes,
        this.#goalPer,
        this.#timeAmount,
        this.#timePer,
      ]) {
        control.disabled = locked;
      }
    };
    // A name the map already has brings its own kind and goal: say so, rather
    // than offer a choice that would be ignored.
    this.#fieldInput.addEventListener('input', () => {
      const existing = findField(this.#view.document, this.#fieldInput.value);
      const field =
        existing === undefined ? undefined : this.#view.document.fields?.[existing];
      lock(field !== undefined);
      if (field !== undefined) {
        this.#fieldKind.value = field.kind;
        const goal = habitGoal(field);
        this.#goalTimes.value = String(goal.times);
        this.#goalPer.value = goal.per;
        showTimeGoal(this.#timeAmount, this.#timePer, timeGoal(field));
        showGoal();
      }
    });
    this.#timeAmount.addEventListener('input', () =>
      this.#timeAmount.setCustomValidity(''),
    );
    const add = (): void => {
      const topic = this.#topic();
      const label = this.#fieldInput.value;
      const timed = timeGoalOf(this.#timeAmount, this.#timePer);
      // A goal that does not read as a length of time is said, not dropped.
      if (
        this.#fieldKind.value === 'time' &&
        !this.#timeAmount.disabled &&
        timed === undefined
      ) {
        this.#timeAmount.setCustomValidity('Not a length of time - try 5h, 30m or 1h30');
        this.#timeAmount.reportValidity();
        return;
      }
      const kind: FieldKind =
        this.#fieldKind.value === 'counter'
          ? { kind: 'counter' }
          : this.#fieldKind.value === 'time'
            ? { kind: 'time', goal: timed ?? { per: 'week' } }
            : { kind: 'habit', goal: goalOf(this.#goalTimes, this.#goalPer) };
      this.#fieldInput.value = '';
      this.#timeAmount.value = '';
      lock(false);
      if (topic !== undefined)
        this.#run(addField(this.#view.document, topic, label, kind), false);
    };
    this.#timeAmount.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        add();
      }
    });
    this.#fieldInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        add();
      } else if (event.key === 'Escape') {
        this.#fieldInput.value = '';
        this.#view.focus();
      }
    });
    this.#fieldAdd.addEventListener('click', add);
  }

  #renderFields(topic: Topic): void {
    const definitions = this.#view.document.fields ?? {};
    const present = Object.keys(topic.fields ?? {})
      .filter((id) => definitions[id] !== undefined)
      .sort();
    const key = JSON.stringify(present.map((id) => [id, definitions[id]]));
    if (key !== this.#fieldsKey) {
      this.#fieldsKey = key;
      this.#fieldRows = new Map();
      this.#fields.replaceChildren(
        ...present.map((id) => this.#fieldRow(id as FieldId, definitions[id]!)),
      );
    }
    for (const id of present) {
      this.#fieldRows.get(id)?.(topic.fields![id]!, definitions[id]!);
    }
    this.#fieldOptions.replaceChildren(
      ...fieldSuggestions(this.#view.document, topic).map((label) => {
        const option = document.createElement('option');
        option.value = label;
        return option;
      }),
    );
  }

  /** One field on the topic: built once, then shown each value by its updater. */
  #fieldRow(id: FieldId, field: FieldDefinition): HTMLElement {
    // Everything acts on the topic as it is NOW - the row outlives many edits.
    const edit = (make: (topic: Topic) => Operation[]): void => {
      const topic = this.#topic();
      // Focus stays here: + is clicked again and again.
      if (topic !== undefined) this.#run(make(topic), false);
    };
    const remove = el('button', {
      className: 'remove',
      text: '×',
      title: `Take “${field.label}” off this topic`,
    });
    remove.setAttribute('aria-label', `Take ${field.label} off this topic`);
    remove.addEventListener('click', () => edit((topic) => removeField(topic, id)));
    const name = el('span', {
      className: 'field-label',
      text: field.label,
      title: field.label,
    });

    if (field.kind === 'counter') {
      const less = el('button', { text: '−', title: 'One less' });
      less.setAttribute('aria-label', `One less ${field.label}`);
      const more = el('button', { text: '+', title: 'One more' });
      more.setAttribute('aria-label', `One more ${field.label}`);
      const count = el('input');
      count.type = 'number';
      count.step = '1';
      count.setAttribute('aria-label', `${field.label}: the count`);
      const current = (topic: Topic): number => {
        const value = topic.fields?.[id];
        return value !== undefined && 'count' in value ? value.count : 0;
      };
      less.addEventListener('click', () =>
        edit((topic) => setCount(topic, id, current(topic) - 1)),
      );
      more.addEventListener('click', () =>
        edit((topic) => setCount(topic, id, current(topic) + 1)),
      );
      count.addEventListener('change', () =>
        edit((topic) => setCount(topic, id, Number(count.value))),
      );
      count.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          count.blur(); // the change commits
        }
      });
      this.#fieldRows.set(id, (value) => {
        if ('count' in value && document.activeElement !== count)
          count.value = String(value.count);
      });
      return el(
        'div',
        { className: 'field-row counter' },
        name,
        less,
        count,
        more,
        remove,
      );
    }

    if (field.kind === 'time') return this.#timeRow(id, field, name, remove, edit);

    // A habit: today, the streak in words, and the last two weeks to fill in.
    // Done several times a day, today is a tally with - and +, and a day in
    // the strip takes a tick per click; otherwise each is done or not.
    const goal = habitGoal(field);
    const several = countsTicks(goal);
    const streak = el('div', { className: 'streak' });
    const strip = el('div', { className: 'days' });
    let head: HTMLElement;
    let showToday: (ticks: number) => void;
    if (several) {
      const fewer = el('button', { text: '−', title: 'One fewer today' });
      fewer.setAttribute('aria-label', `One ${field.label} fewer today`);
      const more = el('button', { text: '+', title: 'One more today' });
      more.setAttribute('aria-label', `One more ${field.label} today`);
      const tally = el('span', { className: 'tally' });
      fewer.addEventListener('click', () =>
        edit((topic) => removeTick(topic, id, todayLocal())),
      );
      more.addEventListener('click', () =>
        edit((topic) => addTick(topic, id, todayLocal())),
      );
      head = el(
        'div',
        { className: 'field-head ticks' },
        name,
        fewer,
        tally,
        more,
        remove,
      );
      showToday = (ticks) => {
        tally.textContent = `${ticks}/${goal.times}`;
        tally.title = `${ticks} of ${goal.times} today`;
        tally.classList.toggle('made', ticks >= goal.times);
        fewer.disabled = ticks === 0;
      };
    } else {
      const today = el('button', { className: 'today', text: '✓ Done today' });
      today.addEventListener('click', () =>
        edit((topic) => toggleDay(topic, id, todayLocal())),
      );
      head = el('div', { className: 'field-head' }, name, today, remove);
      showToday = (ticks) => today.setAttribute('aria-pressed', String(ticks > 0));
    }
    const DAYS = 14;
    const dayButtons: HTMLButtonElement[] = [];
    for (let i = 0; i < DAYS; i++) {
      const day = el('button', { className: 'day' });
      day.addEventListener('click', (event) => {
        const date = day.dataset['date'] as PlainDate | undefined;
        if (date === undefined) return;
        edit((topic) =>
          !several
            ? toggleDay(topic, id, date)
            : event.shiftKey
              ? removeTick(topic, id, date)
              : addTick(topic, id, date),
        );
      });
      dayButtons.push(day);
      strip.append(day);
    }
    this.#fieldRows.set(id, (value) => {
      if (!('done' in value)) return;
      const now = todayLocal();
      const s = habitStreak(value.done, now, goal);
      showToday(s.today);
      const plural = (n: number, word: string): string =>
        `${n} ${word}${n === 1 ? '' : 's'}`;
      streak.textContent =
        goal.per === 'day'
          ? `${plural(s.current, 'day')} in a row${several ? ` at ${goal.times}` : ''} · best ${s.best}`
          : `${s.thisPeriod} of ${goal.times} this ${goal.per} · ${plural(s.current, goal.per)} in a row · best ${s.best}`;
      // The last two weeks, today last - recomputed each time, so a panel
      // left open past midnight moves on with the calendar.
      const ticks = new Map<string, number>();
      for (const day of value.done) ticks.set(day, (ticks.get(day) ?? 0) + 1);
      const t = dayNumber(now);
      dayButtons.forEach((button, i) => {
        const date = dayFromNumber(t - (DAYS - 1 - i));
        const n = ticks.get(date) ?? 0;
        const weekday = new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, {
          weekday: 'short',
          timeZone: 'UTC',
        });
        button.dataset['date'] = date;
        button.title = several
          ? `${weekday} ${date} · ${n} of ${goal.times} - click adds one, Shift+click takes one off`
          : `${weekday} ${date}`;
        button.setAttribute(
          'aria-label',
          several ? `${weekday} ${date}, ${n} of ${goal.times}` : `${weekday} ${date}`,
        );
        button.setAttribute('aria-pressed', String(several ? n >= goal.times : n > 0));
        button.classList.toggle('partial', several && n > 0 && n < goal.times);
        button.classList.toggle('is-today', i === DAYS - 1);
      });
    });
    return el('div', { className: 'field-row habit' }, head, streak, strip);
  }

  /**
   * A time field (ADR-0031): the timer, this period against the goal, the
   * last two weeks, and one day's minutes to add to or correct - today's,
   * or whichever day in the strip was clicked, for time not logged then.
   */
  #timeRow(
    id: FieldId,
    field: FieldDefinition,
    name: HTMLElement,
    remove: HTMLElement,
    edit: (make: (topic: Topic) => Operation[]) => void,
  ): HTMLElement {
    const goal = timeGoal(field);
    /** The day the box and the buttons log to; none chosen is today. */
    let chosen: PlainDate | undefined;
    const dayOf = (): PlainDate => chosen ?? todayLocal();

    const timing = timerControl(field.label, {
      start: (at) => edit((topic) => startTimer(topic, id, at)),
      stop: (minutes) => edit((topic) => stopTimer(topic, id, todayLocal(), minutes)),
    });
    const summary = el('div', { className: 'streak' });
    const strip = el('div', { className: 'days' });
    const which = el('span', { className: 'time-day' });
    const total = el('input');
    total.setAttribute('aria-label', `${field.label}: minutes on the chosen day`);
    total.title = 'How long that day: 45m, 1h20, 1:20 - Enter to set it';
    const plus = (minutes: number, text: string): HTMLButtonElement => {
      const button = el('button', { text, title: `${text} more that day` });
      button.setAttribute('aria-label', `${text} more ${field.label} that day`);
      button.addEventListener('click', () =>
        edit((topic) => logMinutes(topic, id, dayOf(), minutes)),
      );
      return button;
    };
    const editor = el(
      'div',
      { className: 'time-log' },
      which,
      total,
      plus(15, '+15m'),
      plus(30, '+30m'),
      plus(60, '+1h'),
    );

    let shownLog: Readonly<Record<string, number>> = {};
    const commitTotal = (): void => {
      const minutes = parseMinutes(total.value);
      if (minutes === undefined) {
        total.value = formatMinutes(shownLog[dayOf()] ?? 0);
        return;
      }
      edit((topic) => setDayMinutes(topic, id, dayOf(), minutes));
    };
    total.addEventListener('change', commitTotal);
    total.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        total.blur(); // the change commits
      }
    });

    const DAYS = 14;
    const dayButtons: HTMLButtonElement[] = [];
    let show: () => void = () => {};
    for (let i = 0; i < DAYS; i++) {
      const day = el('button', { className: 'day' });
      day.addEventListener('click', () => {
        const date = day.dataset['date'] as PlainDate | undefined;
        if (date === undefined) return;
        // Clicked again, or today: back to logging today.
        chosen = date === chosen || date === todayLocal() ? undefined : date;
        show();
        total.focus();
      });
      dayButtons.push(day);
      strip.append(day);
    }

    show = (): void => {
      const now = todayLocal();
      const day = dayOf();
      const s = timeSummary(shownLog, now, goal);
      const plural = (n: number, word: string): string =>
        `${n} ${word}${n === 1 ? '' : 's'}`;
      const spent = formatMinutes(s.thisPeriod, true);
      const period = goal.per === 'day' ? 'today' : `this ${goal.per}`;
      summary.textContent =
        s.goal === undefined
          ? `${spent} ${period}`
          : `${spent} of ${formatMinutes(s.goal, true)} ${period} · ${plural(s.current, goal.per)} in a row · best ${s.best}`;
      summary.classList.toggle('made', s.met);
      const weekday = (date: PlainDate): string =>
        new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          timeZone: 'UTC',
        });
      which.textContent = day === now ? 'Today' : weekday(day);
      if (document.activeElement !== total)
        total.value = formatMinutes(shownLog[day] ?? 0);
      const t = dayNumber(now);
      dayButtons.forEach((button, i) => {
        const date = dayFromNumber(t - (DAYS - 1 - i));
        const minutes = shownLog[date] ?? 0;
        const label = `${weekday(date)} · ${formatMinutes(minutes, true)}`;
        button.dataset['date'] = date;
        button.title = `${label} - click to log to this day`;
        button.setAttribute('aria-label', label);
        // A day's goal is met or partly met; for a longer goal, a day with
        // any time at all is filled in.
        const daily = goal.per === 'day' && s.goal !== undefined;
        button.setAttribute(
          'aria-pressed',
          String(daily ? minutes >= s.goal! : minutes > 0),
        );
        button.classList.toggle('partial', daily && minutes > 0 && minutes < s.goal!);
        button.classList.toggle('is-today', i === DAYS - 1);
        button.classList.toggle('chosen', date === chosen);
      });
    };

    this.#fieldRows.set(id, (value) => {
      if (!('logged' in value)) return;
      shownLog = value.logged;
      timing.show(value.running);
      show();
    });
    return el(
      'div',
      { className: 'field-row time' },
      el('div', { className: 'field-head' }, name, timing.button, remove),
      timing.stopping,
      summary,
      strip,
      editor,
    );
  }

  #renderRelations(topic: Topic): void {
    const rows = relationsOf(this.#view.document, topic.id);
    // Rebuilt only when the rows themselves change - which relations, which
    // way, to whom - never for a label: a label commits as its box loses
    // focus, and that can be the mousedown on this row's own button.
    const key = JSON.stringify(
      rows.map((r) => [r.relation.id, r.direction, r.other.id, r.other.text]),
    );
    if (key !== this.#relationsKey) {
      this.#relationsKey = key;
      this.#relationInputs = new Map();
      this.#relations.replaceChildren(
        ...rows.map(({ relation, direction, other }) => {
          const name = other.text.map((run) => run.t).join('') || 'Untitled';
          const arrow = el('span', {
            className: 'direction',
            text: direction === 'out' ? '→' : '←',
            title: direction === 'out' ? 'From this topic' : 'To this topic',
          });
          const go = el('button', {
            className: 'other',
            text: name,
            title: `Go to “${name}”`,
          });
          go.addEventListener('click', () => {
            this.#view.goTo(other.id);
            this.#view.focus();
          });

          const label = el('input');
          label.setAttribute('aria-label', `Name of the link with ${name}`);
          const commit = (): void => {
            const now = this.#view.document.relations?.find((r) => r.id === relation.id);
            if (now !== undefined) this.#run(relabel(now, label.value), false);
          };
          label.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              this.#view.focus(); // the blur commits
            } else if (event.key === 'Escape') {
              event.preventDefault();
              label.value =
                this.#view.document.relations?.find((r) => r.id === relation.id)?.label ??
                '';
              this.#view.focus();
            }
          });
          label.addEventListener('blur', commit);
          this.#relationInputs.set(relation.id, label);

          const remove = el('button', { text: '×', title: 'Delete this link' });
          remove.setAttribute('aria-label', `Delete the link with ${name}`);
          remove.addEventListener('click', () => this.#run(unlink(relation), true));
          return el('div', { className: 'relation' }, arrow, go, label, remove);
        }),
      );
    }
    for (const { relation } of rows) {
      const input = this.#relationInputs.get(relation.id);
      if (input !== undefined && document.activeElement !== input)
        input.value = relation.label;
    }
  }

  #buildLinkPane(): void {
    this.#linkLabel.setAttribute('aria-label', 'Name of this link');
    const current = () =>
      this.#view.document.relations?.find((r) => r.id === this.#relationId);
    this.#linkLabel.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.#view.focus(); // the blur commits
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.#linkLabel.value = current()?.label ?? '';
        this.#view.focus();
      }
    });
    this.#linkLabel.addEventListener('blur', () => {
      const relation = current();
      if (relation !== undefined)
        this.#run(relabel(relation, this.#linkLabel.value), false);
    });
    this.#linkDelete.addEventListener('click', () => {
      const relation = current();
      if (relation !== undefined) this.#run(unlink(relation), true);
    });
    for (const [button, end] of [
      [this.#linkFrom, 'from'],
      [this.#linkTo, 'to'],
    ] as const) {
      button.addEventListener('click', () => {
        const relation = current();
        if (relation === undefined) return;
        this.#view.goTo(relation[end]);
        this.#view.focus();
      });
    }
    this.#linkPane.append(
      el('h2', { className: 'panel-topic', text: 'Link' }),
      el(
        'section',
        {},
        el('h3', { text: 'Between' }),
        el(
          'div',
          { className: 'link-ends' },
          this.#linkFrom,
          el('span', { text: '→' }),
          this.#linkTo,
        ),
      ),
      section('Name', this.#linkLabel),
      el('section', {}, this.#linkDelete),
    );
    this.#linkPane.hidden = true;
  }

  #renderLinkPane(relation: {
    readonly from: TopicId;
    readonly to: TopicId;
    readonly label: string;
  }): void {
    const name = (id: TopicId): string =>
      this.#view.document.topics
        .find((t) => t.id === id)
        ?.text.map((run) => run.t)
        .join('') || 'Untitled';
    this.#linkFrom.textContent = name(relation.from);
    this.#linkFrom.title = `Go to “${name(relation.from)}”`;
    this.#linkTo.textContent = name(relation.to);
    this.#linkTo.title = `Go to “${name(relation.to)}”`;
    if (document.activeElement !== this.#linkLabel)
      this.#linkLabel.value = relation.label;
  }
}
