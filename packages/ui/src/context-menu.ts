/**
 * The right-click menu: what can be done to what was clicked - a topic, a
 * link, or the map itself. Before it, a right click on the map got the
 * browser's own menu for a canvas, "Save image as…" and all.
 *
 * Its items are commands (see `commands.ts`), so each shows the same key
 * and greys out at the same moments as everywhere else. A right click
 * selects what it lands on first, as in any file manager, so the menu acts on
 * what was under the pointer. Shift+F10 and the Menu key open it from the
 * keys, for the selection, under it.
 *
 * Arrow keys walk it, Enter runs an item, Escape closes it and gives the
 * keyboard back to the map.
 */
import type { CommandId, MapCommands } from './commands.ts';
import { suggestionFor } from './suggestions.ts';

type Entry = CommandId | '-';

const FOR_TOPIC: readonly Entry[] = [
  'topic',
  'topicBefore',
  'subtopic',
  '-',
  'rename',
  'notes',
  'link',
  'followLink',
  'showHere',
  '-',
  'fold',
  'moveUp',
  'moveDown',
  '-',
  'cut',
  'copy',
  'paste',
  '-',
  'delete',
];
const FOR_RELATION: readonly Entry[] = ['rename', 'delete'];
const FOR_MAP: readonly Entry[] = [
  'fit',
  'actualSize',
  'zoomIn',
  'zoomOut',
  '-',
  'find',
  'filter',
  'vocabulary',
  'gantt',
  'print',
  'exportPng',
  'exportSvg',
  'exportMarkdown',
  'exportOpml',
  'exportDocx',
  'exportXlsx',
  'exportHtml',
  'shortcuts',
];

export class ContextMenu {
  readonly #commands: MapCommands;
  readonly #root: HTMLDivElement;
  readonly #abort = new AbortController();

  constructor(canvas: HTMLCanvasElement, commands: MapCommands) {
    this.#commands = commands;
    const view = commands.view;
    const root = document.createElement('div');
    root.className = 'context-menu';
    root.setAttribute('role', 'menu');
    root.hidden = true;
    document.body.append(root);
    this.#root = root;
    const signal = this.#abort.signal;

    canvas.addEventListener(
      'contextmenu',
      (event) => {
        event.preventDefault();
        // Mid-link, a right click is a way out, not a question.
        if (view.linking) {
          view.cancelLink();
          return;
        }
        if (event.button === 2) {
          const over = view.selectAt(event);
          this.open({ x: event.clientX, y: event.clientY }, this.#entriesFor(over));
        } else {
          this.#openForSelection();
        }
      },
      { signal },
    );
    canvas.addEventListener(
      'keydown',
      (event) => {
        if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
          event.preventDefault();
          if (!view.linking) this.#openForSelection();
        }
      },
      { signal },
    );

    // Anything else - a press elsewhere, the window losing focus or changing
    // size, the wheel - closes it, as it would any menu.
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!this.isOpen) return;
        if (event.target instanceof Node && root.contains(event.target)) return;
        this.close(false);
      },
      { capture: true, signal },
    );
    window.addEventListener('blur', () => this.close(false), { signal });
    window.addEventListener('resize', () => this.close(false), { signal });
    canvas.addEventListener('wheel', () => this.close(false), { passive: true, signal });

    root.addEventListener(
      'keydown',
      (event) => {
        const items = this.#items();
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const step = event.key === 'ArrowDown' ? 1 : -1;
          items[(at + step + items.length) % items.length]?.focus();
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          (event.key === 'Home' ? items[0] : items[items.length - 1])?.focus();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          this.close(true);
        } else if (event.key === 'Tab') {
          event.preventDefault();
          this.close(true);
        }
      },
      { signal },
    );
  }

  get isOpen(): boolean {
    return !this.#root.hidden;
  }

  /** Show `entries` at a point in the window, kept inside it. */
  open(at: { readonly x: number; readonly y: number }, entries: readonly Entry[]): void {
    const commands = this.#commands;
    const status = commands.view.status;
    const children: HTMLElement[] = [];
    for (const entry of entries) {
      if (entry === '-') {
        // No rule first, last, or twice in a row.
        if (children.length > 0 && children[children.length - 1]!.tagName !== 'HR') {
          children.push(document.createElement('hr'));
        }
        continue;
      }
      const command = commands.get(entry);
      const item = document.createElement('button');
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
      item.disabled = !command.enabled(status);
      const label = document.createElement('span');
      label.textContent = command.menuLabel ?? command.label;
      const keys = document.createElement('span');
      keys.className = 'keys';
      keys.textContent = command.keys[0] ?? '';
      item.append(label, keys);
      item.addEventListener('click', () => {
        this.close(false);
        commands.run(entry);
      });
      children.push(item);
    }
    if (children[children.length - 1]?.tagName === 'HR') children.pop();
    this.#root.replaceChildren(...children);

    // Placed, measured, then pulled back inside the window if it would spill.
    const root = this.#root;
    root.hidden = false;
    root.style.left = '0px';
    root.style.top = '0px';
    const box = root.getBoundingClientRect();
    const margin = 4;
    const left = at.x + box.width + margin > window.innerWidth ? at.x - box.width : at.x;
    const top =
      at.y + box.height + margin > window.innerHeight
        ? Math.max(margin, window.innerHeight - box.height - margin)
        : at.y;
    root.style.left = `${Math.max(margin, left)}px`;
    root.style.top = `${Math.max(margin, top)}px`;
    this.#items()[0]?.focus();
  }

  /**
   * Close; `refocus` hands the keyboard back to the map. So does closing
   * while the menu has the focus - the window losing it, say - or the focus
   * would be left on nothing, and no key would work until a click.
   */
  close(refocus: boolean): void {
    if (this.#root.hidden) return;
    const focused = this.#root.contains(document.activeElement);
    this.#root.hidden = true;
    this.#root.replaceChildren();
    if (refocus || focused) this.#commands.view.focus();
  }

  destroy(): void {
    this.#abort.abort();
    this.#root.remove();
  }

  #openForSelection(): void {
    const view = this.#commands.view;
    const over =
      view.selectedRelation !== undefined
        ? 'relation'
        : view.selected !== undefined
          ? 'topic'
          : 'map';
    this.open(view.selectionAnchor(), this.#entriesFor(over));
  }

  #entriesFor(over: 'topic' | 'relation' | 'map'): readonly Entry[] {
    if (over !== 'topic') return over === 'relation' ? FOR_RELATION : FOR_MAP;
    // An agent suggested something here: settling it comes first.
    const view = this.#commands.view;
    return suggestionFor(view.suggestions, view.selected) === undefined
      ? FOR_TOPIC
      : ['acceptSuggestion', 'rejectSuggestion', '-', ...FOR_TOPIC];
  }

  /** The items that can be chosen now, in order. */
  #items(): HTMLButtonElement[] {
    return [...this.#root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  }
}
