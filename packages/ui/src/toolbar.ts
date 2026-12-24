/**
 * The toolbar: the map's commands as buttons - for the mouse, and for anyone
 * who does not know the keys yet. Every button is also a key, and its
 * tooltip says which: both come from `commands.ts`, so they cannot disagree.
 *
 * Built here rather than in each host's HTML, so the Tauri shell and the
 * browser cannot drift apart. A host hands it the commands, and calls
 * `update` with each status so the buttons show what they can do right now.
 */
import type { CommandId, MapCommands } from './commands.ts';
import { bindViewControls } from './host.ts';
import { icon, type IconName } from './icons.ts';
import type { MapViewStatus } from './map-view.ts';

interface Tool {
  readonly button: HTMLButtonElement;
  readonly enabled: (status: MapViewStatus) => boolean;
}

function group(...items: HTMLElement[]): HTMLElement {
  const element = document.createElement('div');
  element.className = 'tool-group';
  element.append(...items);
  return element;
}

export class Toolbar {
  readonly #commands: MapCommands;
  readonly #tools: Tool[] = [];
  readonly #link: HTMLButtonElement;
  readonly #details: HTMLButtonElement;
  readonly #notes: HTMLButtonElement;
  readonly #suggestions: HTMLButtonElement;
  readonly #suggestionCount = document.createElement('span');
  readonly #today: HTMLButtonElement;
  readonly #todayCount = document.createElement('span');
  readonly #gantt: HTMLButtonElement;
  readonly #filter: HTMLButtonElement;
  readonly #zoom: HTMLButtonElement;

  constructor(root: HTMLElement, commands: MapCommands) {
    this.#commands = commands;
    const view = commands.view;
    root.setAttribute('role', 'toolbar');
    root.setAttribute('aria-label', 'Map tools');

    this.#link = this.#tool('link', 'link');
    this.#details = this.#tool('details', 'details');
    this.#notes = this.#tool('notes', 'notes');
    // Shown while an agent has something waiting, or the pane is open.
    this.#suggestions = this.#tool('suggestions', 'suggestions');
    this.#suggestionCount.className = 'tool-count';
    this.#suggestions.append(this.#suggestionCount);
    this.#suggestions.hidden = true;
    // With how many things are still to do today, while there are some.
    this.#today = this.#tool('today', 'today');
    this.#todayCount.className = 'tool-count';
    this.#today.append(this.#todayCount);
    this.#gantt = this.#tool('gantt', 'gantt');
    this.#filter = this.#tool('filter', 'filter');

    // How close the camera is, as MindManager shows it; a click goes to
    // actual size. Fit never goes past it, so small maps open at 100%.
    this.#zoom = document.createElement('button');
    this.#zoom.className = 'tool zoom-level';
    this.#zoom.title = commands.tooltip('actualSize');
    this.#zoom.addEventListener('click', () => commands.run('actualSize'));

    const layout = document.createElement('select');
    layout.setAttribute('aria-label', 'Layout');
    layout.title = 'Layout';
    const routing = document.createElement('select');
    routing.setAttribute('aria-label', 'Branch style');
    routing.title = 'Branch style';
    // Short: the menu's tooltip says what it chooses, and with the zoom level
    // and help added the long names wrapped the toolbar at 1280px.
    for (const [value, label] of [
      ['straight', 'Straight'],
      ['orthogonal', 'Right-angled'],
    ] as const) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = value === view.routing;
      routing.append(option);
    }
    // Fit is wired by `bindViewControls`, with the layout menus.
    const fit = this.#button('fit', commands.get('fit').label, commands.tooltip('fit'));
    bindViewControls({ layout, routing, fit }, view);

    root.replaceChildren(
      group(this.#tool('undo', 'undo'), this.#tool('redo', 'redo')),
      group(this.#tool('topic', 'topic'), this.#tool('subtopic', 'subtopic'), this.#link),
      group(this.#tool('delete', 'delete'), this.#tool('fold', 'fold')),
      group(this.#today, this.#notes, this.#details, this.#suggestions),
      group(
        this.#tool('find', 'find'),
        this.#filter,
        this.#gantt,
        this.#tool('print', 'print', ''),
        this.#exports(),
      ),
      group(
        this.#tool('zoomOut', 'zoomOut', ''),
        this.#zoom,
        this.#tool('zoomIn', 'zoomIn', ''),
        fit,
        layout,
        routing,
      ),
      group(this.#tool('help', 'shortcuts', '')),
    );
    this.#details.setAttribute('aria-pressed', String(commands.panelVisible));
  }

  /** Export, as a menu: one choice a format, back to its label once chosen. */
  #exports(): HTMLSelectElement {
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Export');
    select.title = 'Save the map as a picture, a drawing or an outline';
    const first = document.createElement('option');
    first.textContent = 'Export';
    first.value = '';
    select.append(first);
    for (const id of [
      'exportDocx',
      'exportXlsx',
      'exportHtml',
      'exportPng',
      'exportSvg',
      'exportMarkdown',
      'exportOpml',
    ] as const) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = this.#commands.get(id).label;
      option.title = this.#commands.get(id).title;
      select.append(option);
    }
    select.addEventListener('change', () => {
      const id = select.value as CommandId;
      select.value = '';
      if (id !== ('' as CommandId)) this.#commands.run(id);
    });
    return select;
  }

  /** Show what each button can do now. Call with every MapView status. */
  update(status: MapViewStatus): void {
    for (const tool of this.#tools) tool.button.disabled = !tool.enabled(status);
    this.#link.setAttribute('aria-pressed', String(status.linking));
    this.#link.title = status.linking
      ? 'Cancel linking (Esc)'
      : this.#commands.tooltip('link');
    this.#details.setAttribute('aria-pressed', String(this.#commands.panelVisible));
    this.#notes.setAttribute('aria-pressed', String(this.#commands.notesVisible));
    const open = this.#commands.suggestionsVisible;
    this.#suggestions.setAttribute('aria-pressed', String(open));
    this.#suggestions.hidden = status.suggestions + status.written === 0 && !open;
    // What waits for a yes comes first; what is made already is counted quietly.
    const shown = status.suggestions > 0 ? status.suggestions : status.written;
    this.#suggestionCount.classList.toggle('quiet', status.suggestions === 0);
    const count = shown > 0 ? String(shown) : '';
    if (this.#suggestionCount.textContent !== count)
      this.#suggestionCount.textContent = count;
    this.#today.setAttribute('aria-pressed', String(this.#commands.todayVisible));
    const left = this.#commands.todayOpen;
    const toDo = left > 0 ? String(left) : '';
    if (this.#todayCount.textContent !== toDo) {
      this.#todayCount.textContent = toDo;
      this.#today.title =
        left > 0
          ? `${left} still to do today - ${this.#commands.tooltip('today')}`
          : this.#commands.tooltip('today');
    }
    this.#gantt.setAttribute('aria-pressed', String(this.#commands.ganttVisible));
    this.#filter.setAttribute('aria-pressed', String(this.#commands.filtering));
    this.#filter.title =
      status.filtered === undefined
        ? this.#commands.tooltip('filter')
        : `Showing ${status.filtered.shown} of ${status.filtered.total} topics - ${this.#commands.tooltip('filter')}`;
    const percent = `${Math.round(this.#commands.view.viewport.scale * 100)}%`;
    if (this.#zoom.textContent !== percent) this.#zoom.textContent = percent;
  }

  #button(name: IconName, label: string, title: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.className = 'tool';
    button.title = title;
    button.setAttribute('aria-label', label === '' ? title : label);
    button.append(icon(name));
    if (label !== '') {
      const text = document.createElement('span');
      text.textContent = label;
      button.append(text);
    }
    return button;
  }

  /** A command's button. `label` '' for an icon alone - zoom and help. */
  #tool(name: IconName, id: CommandId, label?: string): HTMLButtonElement {
    const command = this.#commands.get(id);
    const button = this.#button(name, label ?? command.label, this.#commands.tooltip(id));
    button.addEventListener('click', () => this.#commands.run(id));
    this.#tools.push({ button, enabled: command.enabled });
    return button;
  }
}
