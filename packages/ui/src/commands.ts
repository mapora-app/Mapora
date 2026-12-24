/**
 * The map's commands, written once: what each is called, its keys, when it
 * can run and what it does. The toolbar, the right-click menu and the
 * shortcuts sheet are all drawn from this list, so the key a tooltip names is
 * the key that is bound, and a command greyed out in one is greyed in all.
 *
 * Two kinds of key. The ones the map handles itself while it has focus -
 * Enter, Tab, F2, Delete, Space, the arrows - are listed here only to be
 * shown. The rest work from anywhere in the window and are bound here, by
 * `bindKeys` - which is why the map's own handler never needs to know about
 * the panel, the find bar or the sheet.
 *
 * Chosen so the browser never gets them first: Ctrl+N, Ctrl+T and Ctrl+W are
 * the browser's in a tab, whatever the page asks, so no command is on them.
 */
import { linkKind } from '@mapora/core';
import { MAX_SCALE, MIN_SCALE } from '@mapora/render';
import type { FilterBar } from './filter-bar.ts';
import type { FindBar } from './find-bar.ts';
import type { GanttView } from './gantt-view.ts';
import type { NotesPane } from './notes-pane.ts';
import type { MapView, MapViewStatus } from './map-view.ts';
import { printDrawing } from './print.ts';
import { toDocx, toMarkdown, toOpml, toXlsx, type DocxPicture } from '@mapora/convert';
import { interactiveHtml, picturesOf } from './interactive-html.ts';
import { todayLocal } from './today.ts';
import { saveCopy } from './save-copy.ts';
import { shiftAmongSiblings } from './siblings.ts';
import { ShortcutSheet, type ShortcutEntry, type ShortcutSection } from './shortcuts.ts';
import type { SuggestionsPane } from './suggestions-pane.ts';
import type { TodayPane } from './today-pane.ts';
import { acceptOperations, rejectOperations, suggestionFor } from './suggestions.ts';
import type { TopicPanel } from './topic-panel.ts';

export type CommandId =
  | 'undo'
  | 'redo'
  | 'topic'
  | 'topicBefore'
  | 'subtopic'
  | 'rename'
  | 'link'
  | 'followLink'
  | 'showHere'
  | 'delete'
  | 'fold'
  | 'moveUp'
  | 'moveDown'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'notes'
  | 'details'
  | 'suggestions'
  | 'today'
  | 'acceptSuggestion'
  | 'rejectSuggestion'
  | 'find'
  | 'filter'
  | 'gantt'
  | 'print'
  | 'exportPng'
  | 'exportSvg'
  | 'exportMarkdown'
  | 'exportOpml'
  | 'exportDocx'
  | 'exportXlsx'
  | 'exportHtml'
  | 'zoomIn'
  | 'zoomOut'
  | 'actualSize'
  | 'fit'
  | 'vocabulary'
  | 'shortcuts';

export interface Command {
  readonly id: CommandId;
  /** Short, for a toolbar button. */
  readonly label: string;
  /** For a menu, where there is room to say more. Defaults to `label`. */
  readonly menuLabel?: string;
  /** What it does, for a tooltip - without the keys, which `tooltip` adds. */
  readonly title: string;
  /** As shown to the user: "Ctrl+K". Each entry is an alternative. */
  readonly keys: readonly string[];
  readonly enabled: (status: MapViewStatus) => boolean;
  readonly run: () => void;
  /**
   * Hand the keyboard back to the map afterwards. Not for a command that
   * opens a text box - a new topic's name, the note, find - where taking the
   * focus away would close what was just opened.
   */
  readonly refocus: boolean;
}

export interface CommandParts {
  readonly view: MapView;
  readonly panel: TopicPanel;
  /** The notes pane, where the host has one: Notes opens and closes it. */
  readonly notes?: NotesPane;
  /** Agents' suggestions, where the host has the pane: Suggestions opens and closes it. */
  readonly suggestions?: SuggestionsPane;
  /** What is on today, where the host has the pane: Today opens and closes it. */
  readonly today?: TodayPane;
  readonly find: FindBar;
  /** The filter bar, where the host has one: Filter opens and closes it. */
  readonly filter?: FilterBar;
  /** Said when the clipboard refuses a menu's Copy or Paste. */
  readonly notice?: (text: string, kind: 'info' | 'warn') => void;
  /** The host's own keys - saving, opening - for the shortcuts sheet. */
  readonly fileKeys?: readonly ShortcutEntry[];
  /** The map's name, for a printout - and the file name a PDF of it is offered. */
  readonly mapName?: () => string;
  /**
   * The map as a Gantt chart, where the host has one. While it shows, zoom,
   * fit and print are the chart's, and what opens a text box on the map -
   * a new topic, a rename, a link - waits for the map.
   */
  readonly gantt?: GanttView;
  /** The interactive viewer's bundled script, where the host built one: the HTML export carries it. */
  readonly viewerScript?: string;
}

/** The key event's parts that pick a command - so `commandForKey` tests without a DOM. */
export interface KeyPress {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * The window-wide command a key press means, if any. `inText`: the press went
 * to a text box - a name, the note, a tag - where Ctrl+K, Alt+N and Alt+Enter
 * belong to the box; zooming and help still work from there.
 */
export function commandForKey(press: KeyPress, inText: boolean): CommandId | undefined {
  const chord = press.ctrlKey || press.metaKey;
  const key = press.key;
  if (key === 'F1' && !chord && !press.altKey) return 'shortcuts';
  // Alt as well as Ctrl is AltGr on Windows, which types characters - [, @, {
  // - on many layouts. A chord with Alt in it is never one of these.
  if (chord && !press.altKey) {
    if (key === '/') return 'shortcuts';
    if (key === '=' || key === '+') return 'zoomIn';
    if (key === '-' || key === '_') return 'zoomOut';
    if (key === '0') return 'fit';
    if (!inText && press.shiftKey && key.toLowerCase() === 'f') return 'filter';
    if (!inText && !press.shiftKey && key.toLowerCase() === 'g') return 'gantt';
    // From a text box too: the browser's own print would print the screen.
    if (!press.shiftKey && key.toLowerCase() === 'p') return 'print';
    if (!inText && key === 'Enter') return press.shiftKey ? 'showHere' : 'followLink';
    if (!inText && !press.shiftKey && key.toLowerCase() === 'k') return 'link';
    return undefined;
  }
  if (press.altKey && !chord && !inText) {
    if (key.toLowerCase() === 'n' && !press.shiftKey) return 'notes';
    if (key.toLowerCase() === 's' && !press.shiftKey) return 'suggestions';
    if (key.toLowerCase() === 't' && !press.shiftKey) return 'today';
    if (key === 'Enter') return 'details';
  }
  return undefined;
}

/** Whether the panel was last left shown or hidden, between runs. */
const PANEL_KEY = 'mapora.panel';

/** How far one press of zoom in or out goes. */
const ZOOM_STEP = 1.25;

export class MapCommands {
  readonly #view: MapView;
  readonly #panel: TopicPanel;
  readonly #notes: NotesPane | undefined;
  readonly #filter: FilterBar | undefined;
  readonly #suggestions: SuggestionsPane | undefined;
  readonly #today: TodayPane | undefined;
  readonly #notice: (text: string, kind: 'info' | 'warn') => void;
  readonly #fileKeys: readonly ShortcutEntry[];
  readonly #gantt: GanttView | undefined;
  readonly #mapName: (() => string) | undefined;
  readonly #viewerScript: string | undefined;
  readonly #commands: ReadonlyMap<CommandId, Command>;
  #sheet: ShortcutSheet | undefined = undefined;

  constructor(parts: CommandParts) {
    const { view, panel, find } = parts;
    this.#view = view;
    this.#panel = panel;
    this.#notes = parts.notes;
    this.#filter = parts.filter;
    this.#suggestions = parts.suggestions;
    this.#today = parts.today;
    this.#notice = parts.notice ?? (() => undefined);
    this.#fileKeys = parts.fileKeys ?? [];
    this.#gantt = parts.gantt;
    this.#mapName = parts.mapName;
    this.#viewerScript = parts.viewerScript;
    const gantt = parts.gantt;
    // On the chart, the map's canvas is out of sight: nothing that opens a
    // text box on it - a name, a link - can work there.
    const onMap = (): boolean => gantt?.visible !== true;

    // A selected link is not a place to add a topic, fold, or write a note.
    // A topic shown from a linked map is there to read: what edits is off
    // for it, and folding it or copying it is not.
    const free = (s: MapViewStatus): boolean =>
      !s.linking && s.selectedRelation === undefined && !s.selectedElsewhere;
    const onTopic = (s: MapViewStatus): boolean => s.selected !== undefined && !s.linking;
    const onOwn = (s: MapViewStatus): boolean => onTopic(s) && !s.selectedElsewhere;
    const notRoot = (s: MapViewStatus): boolean =>
      onOwn(s) && s.selected !== view.document.root;
    // This map's own topic, or one shown from a linked map.
    const selectedTopic = () =>
      view.document.topics.find((t) => t.id === view.selected) ??
      (view.selected === undefined ? undefined : view.shownTopic(view.selected)?.topic);
    // Exact - not at the end it would move past - because only a menu asks:
    // no toolbar button re-checks these on every repaint.
    const canShift = (s: MapViewStatus, delta: -1 | 1): boolean =>
      notRoot(s) && shiftAmongSiblings(view.document, s.selected!, delta).length > 0;

    const list: Command[] = [
      {
        id: 'undo',
        label: 'Undo',
        title: 'Undo',
        keys: ['Ctrl+Z'],
        enabled: (s) => s.canUndo && !s.linking,
        run: () => view.undo(),
        refocus: true,
      },
      {
        id: 'redo',
        label: 'Redo',
        title: 'Redo',
        keys: ['Ctrl+Y', 'Ctrl+Shift+Z'],
        enabled: (s) => s.canRedo && !s.linking,
        run: () => view.redo(),
        refocus: true,
      },
      {
        id: 'topic',
        label: 'Topic',
        menuLabel: 'New topic after',
        title: 'Add a topic after this one',
        keys: ['Enter'],
        enabled: (s) => free(s) && onMap(),
        run: () => view.addSibling(),
        refocus: false,
      },
      {
        id: 'topicBefore',
        label: 'Topic before',
        menuLabel: 'New topic before',
        title: 'Add a topic before this one',
        keys: ['Shift+Enter'],
        enabled: (s) => free(s) && onMap(),
        run: () => view.addSibling(true),
        refocus: false,
      },
      {
        id: 'subtopic',
        label: 'Subtopic',
        menuLabel: 'New subtopic',
        title: 'Add a subtopic',
        keys: ['Tab', 'Insert'],
        enabled: (s) => free(s) && onMap(),
        run: () => view.addChild(),
        refocus: false,
      },
      {
        id: 'rename',
        label: 'Rename',
        title: 'Rename the selected topic or link',
        keys: ['F2'],
        enabled: (s) =>
          onMap() &&
          !s.linking &&
          !s.selectedElsewhere &&
          (s.selected !== undefined || s.selectedRelation !== undefined),
        run: () => {
          const relation = view.selectedRelation;
          if (relation !== undefined) view.beginEditRelation(relation);
          else view.beginEdit();
        },
        refocus: false,
      },
      {
        id: 'link',
        label: 'Link',
        menuLabel: 'Link to another topic',
        title: 'Link this topic to another',
        keys: ['Ctrl+K'],
        enabled: (s) =>
          onMap() && ((s.selected !== undefined && !s.selectedElsewhere) || s.linking),
        run: () => this.#linkFromSelection(),
        refocus: false,
      },
      {
        id: 'followLink',
        label: 'Open',
        get menuLabel() {
          const href = selectedTopic()?.link?.href;
          const kind = href === undefined ? undefined : linkKind(href);
          return kind === 'web'
            ? 'Open the web page'
            : kind === 'mail'
              ? 'Write the email'
              : 'Open the linked map';
        },
        title: 'Open the map or page this topic links to',
        keys: ['Ctrl+Enter'],
        enabled: (s) => onOwn(s) && selectedTopic()?.link !== undefined,
        run: () => view.followLink(),
        refocus: false,
      },
      {
        id: 'showHere',
        label: 'Show here',
        get menuLabel() {
          return view.selected !== undefined && view.isShownHere(view.selected)
            ? 'Hide the linked map'
            : 'Show the linked map here';
        },
        title: "Show the linked map's topics under this one, to read without leaving",
        keys: ['Ctrl+Shift+Enter'],
        enabled: (s) => {
          const href = onOwn(s) && onMap() ? selectedTopic()?.link?.href : undefined;
          return href !== undefined && linkKind(href) === 'map';
        },
        run: () => void view.toggleShownHere(),
        refocus: true,
      },
      {
        id: 'delete',
        label: 'Delete',
        title: 'Delete the selected topic and its subtopics, or the selected link',
        keys: ['Delete'],
        enabled: (s) => notRoot(s) || (s.selectedRelation !== undefined && !s.linking),
        run: () => view.deleteSelection(),
        refocus: true,
      },
      {
        id: 'fold',
        label: 'Fold',
        get menuLabel() {
          return selectedTopic()?.collapsed === true ? 'Unfold' : 'Fold';
        },
        title: 'Fold or unfold the subtopics',
        keys: ['Space'],
        // A leaf has nothing to fold.
        enabled: (s) => onTopic(s) && view.hasSubtopics(s.selected!),
        run: () => view.toggleCollapse(),
        refocus: true,
      },
      {
        id: 'moveUp',
        label: 'Move up',
        title: 'Move this topic one place earlier among its siblings',
        keys: ['Alt+↑'],
        enabled: (s) => canShift(s, -1),
        run: () => view.shiftSelection(-1),
        refocus: true,
      },
      {
        id: 'moveDown',
        label: 'Move down',
        title: 'Move this topic one place later among its siblings',
        keys: ['Alt+↓'],
        enabled: (s) => canShift(s, 1),
        run: () => view.shiftSelection(1),
        refocus: true,
      },
      {
        id: 'cut',
        label: 'Cut',
        title: 'Cut this branch to the clipboard',
        keys: ['Ctrl+X'],
        enabled: notRoot,
        run: () => void this.#copyOut(true),
        refocus: true,
      },
      {
        id: 'copy',
        label: 'Copy',
        title: 'Copy this branch to the clipboard, as an outline any app can read',
        keys: ['Ctrl+C'],
        enabled: onTopic,
        run: () => void this.#copyOut(false),
        refocus: true,
      },
      {
        id: 'paste',
        label: 'Paste',
        title: 'Paste under this topic - a copied branch, or any indented outline',
        keys: ['Ctrl+V'],
        enabled: onOwn,
        run: () => void this.#pasteIn(),
        refocus: true,
      },
      {
        id: 'notes',
        label: 'Notes',
        title:
          "Show or hide the notes pane - the selected topic's note, to write or read",
        keys: ['Alt+N'],
        enabled: (s) => this.#notes !== undefined && !s.linking,
        run: () => this.#toggleNotes(),
        refocus: false,
      },
      {
        id: 'filter',
        label: 'Filter',
        menuLabel: 'Filter the map…',
        title:
          'Show only some topics - by tag, marker, type, priority, progress or due date - and save that as a view',
        keys: ['Ctrl+Shift+F'],
        enabled: (s) => this.#filter !== undefined && !s.linking,
        run: () => {
          this.#filter?.toggle();
          this.#view.draw();
        },
        refocus: false,
      },
      {
        id: 'suggestions',
        label: 'Suggestions',
        title:
          'Show or hide what agents suggest, to accept or reject - and what they changed directly, to keep or undo',
        keys: ['Alt+S'],
        enabled: (s) => this.#suggestions !== undefined && !s.linking,
        run: () => this.#toggleSuggestions(),
        refocus: false,
      },
      {
        id: 'today',
        label: 'Today',
        title:
          'Show or hide what is on today - tasks due, habits and time - to tick from one place',
        keys: ['Alt+T'],
        enabled: () => this.#today !== undefined,
        run: () => this.#toggleToday(),
        refocus: false,
      },
      // The selection's suggestion - a topic an agent proposed, or one it would change.
      {
        id: 'acceptSuggestion',
        label: 'Accept',
        menuLabel: 'Accept suggestion',
        title: 'Make the change an agent suggested here - one step, which Ctrl+Z undoes',
        keys: [],
        enabled: (s) =>
          !s.linking &&
          acceptOperations(view.suggestions, this.#suggestionHere()).length > 0,
        run: () =>
          void view.run(acceptOperations(view.suggestions, this.#suggestionHere())),
        refocus: true,
      },
      {
        id: 'rejectSuggestion',
        label: 'Reject',
        menuLabel: 'Reject suggestion',
        title: 'Turn down the change an agent suggested here - the map stays as it is',
        keys: [],
        enabled: (s) => !s.linking && this.#suggestionHere().length > 0,
        run: () =>
          void view.run(rejectOperations(view.suggestions, this.#suggestionHere())),
        refocus: true,
      },
      {
        id: 'details',
        label: 'Details',
        title: 'Show or hide the topic panel',
        keys: ['Alt+Enter'],
        enabled: () => true,
        run: () => this.showPanel(!this.#panel.visible),
        refocus: true,
      },
      {
        id: 'find',
        label: 'Find',
        title: 'Find topics by name or note',
        keys: ['Ctrl+F'],
        enabled: (s) => !s.linking,
        run: () => find.open(),
        refocus: false,
      },
      {
        id: 'print',
        label: 'Print',
        menuLabel: 'Print or save as PDF…',
        title: 'Print the whole map, or save it as a PDF from the print dialog',
        keys: ['Ctrl+P'],
        enabled: (s) => !s.linking,
        run: () => {
          const name = parts.mapName?.() ?? 'Map';
          if (gantt?.visible === true) {
            printDrawing(gantt.printable(), name);
            return;
          }
          void view
            .printable()
            .then((printed) => printDrawing(printed, name))
            .catch((error: unknown) =>
              this.#notice(`Printing failed: ${String(error)}`, 'warn'),
            );
        },
        refocus: true,
      },
      ...(
        [
          [
            'exportPng',
            'PNG',
            'Export as a picture (PNG)…',
            'Save the whole map as a PNG picture',
          ],
          [
            'exportSvg',
            'SVG',
            'Export as a drawing (SVG)…',
            'Save the whole map as an SVG drawing, sharp at any size',
          ],
          [
            'exportMarkdown',
            'Markdown',
            'Export as Markdown…',
            'Save the outline - names, notes, tasks - as Markdown',
          ],
          [
            'exportOpml',
            'OPML',
            'Export as OPML…',
            'Save the outline as OPML, which outliners and other mind mappers open',
          ],
          [
            'exportDocx',
            'Word',
            'Export to Word…',
            'Save the map as a Word document - topics as headings, with notes, tasks and pictures',
          ],
          [
            'exportXlsx',
            'Excel',
            'Export to Excel…',
            'Save the map as an Excel workbook - an outline sheet and a Gantt sheet',
          ],
          [
            'exportHtml',
            'Web page',
            'Export as an interactive web page…',
            'Save the map as one web page that opens in any browser - pan, zoom, fold, search and read the notes',
          ],
        ] as const
      ).map(([id, label, menuLabel, title]): Command => ({
        id,
        label,
        menuLabel,
        title,
        keys: [],
        enabled: (s) =>
          !s.linking && (id !== 'exportHtml' || parts.viewerScript !== undefined),
        run: () => {
          void this.#export(id).catch((error: unknown) =>
            this.#notice(`Export failed: ${String(error)}`, 'warn'),
          );
        },
        refocus: true,
      })),
      {
        id: 'gantt',
        label: 'Gantt',
        menuLabel: 'Gantt chart',
        title: "Show the map's tasks on a timeline by their dates - or the map again",
        keys: ['Ctrl+G'],
        enabled: (s) => gantt !== undefined && !s.linking,
        run: () => this.showGantt(gantt?.visible !== true),
        refocus: false,
      },
      // Greyed at the limits rather than clicking to no effect.
      {
        id: 'zoomIn',
        label: 'Zoom in',
        title: 'Zoom in',
        keys: ['Ctrl+='],
        enabled: () => !onMap() || view.viewport.scale < MAX_SCALE,
        run: () => (onMap() ? view.zoomBy(ZOOM_STEP) : gantt!.zoomBy(ZOOM_STEP)),
        refocus: true,
      },
      {
        id: 'zoomOut',
        label: 'Zoom out',
        title: 'Zoom out',
        keys: ['Ctrl+-'],
        enabled: () => !onMap() || view.viewport.scale > MIN_SCALE,
        run: () => (onMap() ? view.zoomBy(1 / ZOOM_STEP) : gantt!.zoomBy(1 / ZOOM_STEP)),
        refocus: true,
      },
      {
        id: 'actualSize',
        label: 'Actual size',
        title: 'Zoom to actual size',
        keys: [],
        enabled: () => onMap() && view.viewport.scale !== 1,
        run: () => view.zoomBy(1 / view.viewport.scale),
        refocus: true,
      },
      {
        id: 'fit',
        label: 'Fit',
        menuLabel: 'Fit the map',
        title: 'Fit the whole map in the window',
        keys: ['Ctrl+0'],
        enabled: () => true,
        run: () => (onMap() ? view.fit() : gantt!.fit()),
        refocus: true,
      },
      {
        id: 'vocabulary',
        label: 'Tags & markers',
        menuLabel: 'Tags, counters and markers…',
        title: "Rename, join or delete this map's tags, counters, habits and markers",
        keys: [],
        enabled: () => true,
        run: () => this.#panel.manageVocabulary(),
        refocus: false,
      },
      {
        id: 'shortcuts',
        label: 'Shortcuts',
        menuLabel: 'Keyboard shortcuts',
        title: 'Every key, on one sheet',
        keys: ['F1', 'Ctrl+/'],
        enabled: () => true,
        run: () => this.#openSheet(),
        refocus: false,
      },
    ];
    this.#commands = new Map(list.map((command) => [command.id, command]));

    let stored: string | null = null;
    try {
      stored = localStorage.getItem(PANEL_KEY);
    } catch {
      // Blocked storage: the panel starts shown, and the choice lasts the session.
    }
    // Optional, and out of the way until asked for: the map and its notes come first.
    this.#panel.visible = stored === 'shown';
  }

  get view(): MapView {
    return this.#view;
  }

  get(id: CommandId): Command {
    return this.#commands.get(id)!;
  }

  /** The title with its keys, as a tooltip: "Link this topic to another (Ctrl+K)". */
  tooltip(id: CommandId): string {
    const { title, keys } = this.get(id);
    return keys.length === 0 ? title : `${title} (${keys.join(' or ')})`;
  }

  /** Run a command if it can run now; true if it did. */
  run(id: CommandId): boolean {
    const command = this.get(id);
    if (!command.enabled(this.#view.status)) return false;
    command.run();
    if (command.refocus) this.#focus();
    return true;
  }

  /** Save the map in another form, named after it - see the export commands. */
  async #export(kind: Extract<CommandId, `export${string}`>): Promise<void> {
    const name = (this.#mapName?.() ?? 'Map').replace(/\.(mmap|mapora)$/i, '');
    const [bytes, extension] = await this.#exported(kind, name);
    await saveCopy(`${name}.${extension}`, bytes);
  }

  /** The map in the form `kind` names, and that form's file extension. */
  async #exported(
    kind: Extract<CommandId, `export${string}`>,
    name: string,
  ): Promise<readonly [Uint8Array, string]> {
    const view = this.#view;
    const text = (s: string) => new TextEncoder().encode(s);
    switch (kind) {
      case 'exportPng':
        return [new Uint8Array(await (await view.pngOf()).arrayBuffer()), 'png'];
      case 'exportSvg':
        return [text((await view.printable()).svg), 'svg'];
      case 'exportMarkdown':
        return [text(toMarkdown(view.document)), 'md'];
      case 'exportOpml':
        return [text(toOpml(view.document)), 'opml'];
      case 'exportDocx':
        return [toDocx(view.document, await this.#pictures()), 'docx'];
      case 'exportXlsx':
        return [
          toXlsx(view.document, {
            today: todayLocal(),
            // From the chart, the chart's sheet in front.
            open: this.#gantt?.visible === true ? 'gantt' : 'outline',
          }),
          'xlsx',
        ];
      case 'exportHtml':
        return [text(await this.#html(name)), 'html'];
    }
  }

  /** Every topic's picture, read for an export that carries them. */
  async #pictures(): Promise<Map<string, DocxPicture>> {
    const pictures = new Map<string, DocxPicture>();
    for (const topic of this.#view.document.topics) {
      const image = topic.image;
      if (image === undefined || pictures.has(image.sha256)) continue;
      const bytes = await this.#view.readFile(image.sha256);
      if (bytes !== undefined) pictures.set(image.sha256, { bytes, type: image.type });
    }
    return pictures;
  }

  /** The map as an interactive web page, its pictures inside it. */
  async #html(name: string): Promise<string> {
    const view = this.#view;
    const pictures = new Map<string, Uint8Array>();
    for (const sha256 of picturesOf(view.document)) {
      const bytes = await view.readFile(sha256);
      if (bytes !== undefined) pictures.set(sha256, bytes);
    }
    return interactiveHtml(view.document, {
      title: name,
      script: this.#viewerScript ?? '',
      pictures,
    });
  }

  /** Whichever shows: the chart or the map. */
  #focus(): void {
    if (this.#gantt?.visible === true) this.#gantt.focus();
    else this.#view.focus();
  }

  get ganttVisible(): boolean {
    return this.#gantt?.visible === true;
  }

  /** Show the Gantt chart in the map's place, or the map again. */
  showGantt(shown: boolean): void {
    const gantt = this.#gantt;
    if (gantt === undefined || gantt.visible === shown) return;
    this.#view.cancelEdit();
    if (shown) gantt.show();
    else {
      gantt.hide();
      this.#view.focus();
    }
    // A status, so the toolbar shows which is up and greys what waits for the map.
    this.#view.draw();
  }

  get panelVisible(): boolean {
    return this.#panel.visible;
  }

  /** Show or hide the topic panel, and remember which for next time. */
  showPanel(visible: boolean): void {
    this.#panel.visible = visible;
    try {
      localStorage.setItem(PANEL_KEY, visible ? 'shown' : 'hidden');
    } catch {
      // Remembered for this window only.
    }
    // A status, so the toolbar's Details button shows the new state.
    this.#view.draw();
  }

  /**
   * The window-wide keys - see the top of this file. Each is taken from the
   * browser even when its command cannot run now: Ctrl+K greyed out should do
   * nothing, not open the browser's search.
   */
  bindKeys(target: Window): void {
    target.addEventListener('keydown', (event) => {
      if (event.defaultPrevented) return;
      // A dialog open over the map - the sheet - has the keys to itself.
      if (event.target instanceof Element && event.target.closest('dialog') !== null)
        return;
      const id = commandForKey(event, isTextEntry(event.target));
      if (id === undefined) return;
      event.preventDefault();
      this.run(id);
    });
  }

  /** Open the notes to write - or, open already, put them away and go back to the map. */
  #toggleNotes(): void {
    const notes = this.#notes;
    if (notes === undefined) return;
    if (notes.visible) {
      notes.visible = false;
      this.#focus();
    } else {
      notes.open();
    }
    // A status, so the toolbar's Notes button shows the new state.
    this.#view.draw();
  }

  get notesVisible(): boolean {
    return this.#notes?.visible === true;
  }

  /** Open the suggestions - or, open already, put them away and go back to the map. */
  #toggleSuggestions(): void {
    const pane = this.#suggestions;
    if (pane === undefined) return;
    pane.visible = !pane.visible;
    if (!pane.visible) this.#focus();
    this.#view.draw();
  }

  /** Open Today - or, open already, put it away and go back to the map. */
  #toggleToday(): void {
    const pane = this.#today;
    if (pane === undefined) return;
    pane.visible = !pane.visible;
    if (!pane.visible) this.#focus();
    this.#view.draw();
  }

  get todayVisible(): boolean {
    return this.#today?.visible === true;
  }

  /** What is still to do today, for the toolbar's count; 0 where the host has no pane. */
  get todayOpen(): number {
    return this.#today?.open ?? 0;
  }

  /** The filter bar is open, or a filter is on. */
  get filtering(): boolean {
    return this.#filter?.isOpen === true || this.#view.filter !== undefined;
  }

  get suggestionsVisible(): boolean {
    return this.#suggestions?.visible === true;
  }

  /** The selection's waiting suggestion, as the one part to settle - or none. */
  #suggestionHere(): { readonly proposal: string; readonly part: number }[] {
    const here = suggestionFor(this.#view.suggestions, this.#view.selected);
    return here === undefined ? [] : [here];
  }

  #linkFromSelection(): void {
    const view = this.#view;
    if (view.linking) {
      view.cancelLink();
      view.focus();
      return;
    }
    void view.beginLink().then((made) => {
      if (made === undefined) return;
      // Straight into naming it, which happens in the panel.
      if (!this.#panel.visible) this.showPanel(true);
      this.#panel.editRelation(made);
    });
  }

  /**
   * Copy and Cut from a menu. Ctrl+C and Ctrl+X raise the clipboard EVENTS,
   * which the map answers and which need no permission; a menu click can
   * raise the same one, so it does. Only if that is refused does it write
   * through the API, which a window may refuse too - and a cut then deletes
   * only once the branch is safely on the clipboard.
   */
  async #copyOut(cut: boolean): Promise<void> {
    this.#view.focus();
    if (document.execCommand(cut ? 'cut' : 'copy')) return;
    const text = this.#view.copy();
    if (text === undefined) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      this.#notice(
        `The clipboard did not take it. Ctrl+${cut ? 'X' : 'C'} on the map works without asking.`,
        'warn',
      );
      return;
    }
    if (cut) this.#view.deleteSelection();
  }

  async #pasteIn(): Promise<void> {
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      this.#notice(
        'This window was not allowed to read the clipboard. Ctrl+V on the map works without asking.',
        'warn',
      );
      return;
    }
    if (text.trim() !== '') this.#view.paste(text);
  }

  #openSheet(): void {
    this.#sheet ??= new ShortcutSheet(this.#sections(), () => this.#view.focus());
    this.#sheet.open();
  }

  /** The sheet's contents: every command with a key, and what the mouse does. */
  #sections(): ShortcutSection[] {
    const entry = (id: CommandId): ShortcutEntry => ({
      keys: this.get(id).keys,
      does: this.get(id).title,
    });
    const sections: ShortcutSection[] = [
      {
        title: 'Topics',
        entries: [
          entry('topic'),
          entry('topicBefore'),
          entry('subtopic'),
          {
            keys: ['F2', 'type'],
            does: 'Rename the selected topic - typing replaces the name',
          },
          entry('delete'),
          entry('fold'),
          entry('moveUp'),
          entry('moveDown'),
          {
            keys: ['drag'],
            does: "Move a topic: onto another's middle puts it under it, onto an edge puts it before or after",
          },
          { keys: ['Esc'], does: 'Cancel a rename, a drag or a link' },
        ],
      },
      {
        title: 'Getting around',
        entries: [
          { keys: ['←', '→', '↑', '↓'], does: 'Select the next topic that way' },
          entry('find'),
          { keys: ['F3', 'Shift+F3'], does: 'Next match, previous match' },
          entry('zoomIn'),
          entry('zoomOut'),
          { keys: ['wheel'], does: 'Zoom about the pointer' },
          entry('fit'),
          { keys: ['drag the background'], does: 'Pan' },
        ],
      },
      {
        title: 'Links',
        entries: [
          entry('link'),
          {
            keys: ['click a link'],
            does: 'Select it - then F2 renames it and Delete removes it',
          },
          { keys: ["drag a link's end"], does: 'Move that end to another topic' },
          entry('followLink'),
          entry('showHere'),
          {
            keys: ["click a topic's ↗"],
            does: 'Open the map or page it leads to - set under "Opens" in the panel',
          },
        ],
      },
      {
        title: 'Notes and details',
        entries: [
          entry('notes'),
          entry('details'),
          entry('suggestions'),
          entry('today'),
          entry('filter'),
          { keys: ['right-click a suggestion'], does: 'Accept it, or reject it' },
          {
            keys: ['Ctrl+B', 'Ctrl+I', 'Ctrl+K'],
            does: 'In a note: bold, italic, a link',
          },
          { keys: ['Esc'], does: 'From a note or the panel, back to the map' },
        ],
      },
      {
        title: 'Clipboard and history',
        entries: [
          entry('cut'),
          entry('copy'),
          entry('paste'),
          entry('undo'),
          entry('redo'),
        ],
      },
      { title: 'Paper', entries: [entry('print')] },
      {
        title: 'Gantt chart',
        entries: [
          entry('gantt'),
          {
            keys: ['drag a bar', 'drag its ends'],
            does: 'Move a task, or change its start or due date',
          },
          { keys: ['drag across a row'], does: 'Give that topic dates' },
          {
            keys: ["drag a bar's circle"],
            does: 'Onto another bar: that task now waits for this one',
          },
          { keys: ['←', '→'], does: 'Move the selected task a day' },
          { keys: ['Shift+←', 'Shift+→'], does: 'Its due date a day earlier or later' },
          { keys: ['Home'], does: 'Show today' },
        ],
      },
    ];
    if (this.#fileKeys.length > 0)
      sections.push({ title: 'Files', entries: this.#fileKeys });
    sections.push({
      title: 'Help',
      entries: [
        entry('shortcuts'),
        { keys: ['right-click', 'Shift+F10'], does: 'What can be done here' },
      ],
    });
    return sections;
  }
}

/** A text box, where letters and Ctrl+K are the box's. */
function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
}
