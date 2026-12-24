/**
 * The find bar: Ctrl+F over the map.
 *
 * Type to search names and notes - accents and case ignored - and the map
 * goes to the first match from where you are, ringing every match. Enter or
 * F3 goes to the next, Shift with either to the one before, Escape closes and
 * leaves you on the match. Stepping to a match inside a folded branch unfolds
 * it, as one undoable step: you asked to see it. Typing never does.
 *
 * The logic is `find.ts`; this is the input box around it.
 */
import type { MaporaDocument, TopicId } from '@mapora/core';
import { findTopics, stepMatch, type FindMatch } from './find.ts';

/** What the bar needs of a MapView. */
export interface FindView {
  readonly document: MaporaDocument;
  readonly selected: TopicId | undefined;
  isShown(id: TopicId): boolean;
  goTo(id: TopicId): void;
  setHighlights(ids: ReadonlySet<TopicId> | undefined): void;
  focus(): void;
}

export class FindBar {
  readonly #root: HTMLElement;
  readonly #view: FindView;
  readonly #input = document.createElement('input');
  readonly #count = document.createElement('span');
  readonly #notes = document.createElement('input');

  #matches: FindMatch[] = [];
  /** The document the matches were found in: stale once it is edited. */
  #searched: MaporaDocument | undefined;
  #current = -1;

  constructor(root: HTMLElement, view: FindView) {
    this.#root = root;
    this.#view = view;
    this.#root.hidden = true;
    this.#root.setAttribute('role', 'search');

    this.#input.type = 'search';
    this.#input.placeholder = 'Find…';
    this.#input.setAttribute('aria-label', 'Find topics');
    this.#input.addEventListener('input', () => this.#search(true));
    this.#input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.step(event.shiftKey ? -1 : 1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });

    this.#count.className = 'find-count';
    this.#count.setAttribute('aria-live', 'polite');

    this.#notes.type = 'checkbox';
    this.#notes.checked = true;
    this.#notes.addEventListener('change', () => this.#search(true));
    const notesLabel = document.createElement('label');
    notesLabel.append(this.#notes, ' notes');
    notesLabel.title = 'Search notes as well as names';

    const button = (text: string, title: string, run: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.textContent = text;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', run);
      return b;
    };
    this.#root.replaceChildren(
      this.#input,
      this.#count,
      notesLabel,
      button('↑', 'Previous match (Shift+Enter)', () => this.step(-1)),
      button('↓', 'Next match (Enter)', () => this.step(1)),
      button('×', 'Close (Esc)', () => this.close()),
    );
  }

  get isOpen(): boolean {
    return !this.#root.hidden;
  }

  /**
   * Ctrl+F opens it, F3 and Shift+F3 step - from anywhere in the window,
   * which is why a host binds them rather than the map: the map only hears
   * keys while it has focus, and Ctrl+F from the notes box must still work.
   * Each is taken from the browser, whose own find would search the toolbar.
   */
  bindKeys(target: Window): void {
    target.addEventListener('keydown', (event) => {
      const chord = event.ctrlKey || event.metaKey;
      // Not with Shift: Ctrl+Shift+F is the filter's.
      if (chord && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        this.open();
      } else if (event.key === 'F3') {
        event.preventDefault();
        if (this.isOpen) this.step(event.shiftKey ? -1 : 1);
        else this.open();
      }
    });
  }

  open(): void {
    this.#root.hidden = false;
    this.#input.focus();
    this.#input.select();
    if (this.#input.value !== '') this.#search(true);
  }

  /** Close, leaving the selection on the match it was at. */
  close(): void {
    this.#root.hidden = true;
    this.#view.setHighlights(undefined);
    this.#view.focus();
  }

  /** The next match (1) or the previous (-1), going round at the ends. */
  step(direction: 1 | -1): void {
    if (this.#searched !== this.#view.document) this.#search(false);
    if (this.#matches.length === 0) return;
    this.#current = stepMatch(
      this.#view.document,
      this.#matches,
      this.#view.selected,
      direction,
      false,
    );
    this.#go();
  }

  /** Search again; `move` goes to the first match from the selection on. */
  #search(move: boolean): void {
    const doc = this.#view.document;
    this.#searched = doc;
    this.#matches = findTopics(doc, this.#input.value, { notes: this.#notes.checked });
    this.#view.setHighlights(
      this.#matches.length > 0 ? new Set(this.#matches.map((m) => m.id)) : undefined,
    );
    this.#current = -1;
    if (move) {
      // Typing goes only to matches already on the map. Unfolding is an edit,
      // and a search letter by letter would leave branches open that nobody
      // asked to open; the folded topic is ringed, and Enter unfolds to it.
      const shown = this.#matches.filter((m) => this.#view.isShown(m.id));
      const index = stepMatch(doc, shown, this.#view.selected, 1, true);
      if (index >= 0) this.#current = this.#matches.indexOf(shown[index]!);
    }
    if (this.#current >= 0) this.#go();
    else this.#showCount();
  }

  #go(): void {
    const match = this.#matches[this.#current];
    if (match === undefined) return;
    this.#view.goTo(match.id);
    // Unfolding to it was an edit: the matches stay right, but their document
    // is the one before it. Adopt the new one rather than search again.
    this.#searched = this.#view.document;
    this.#showCount();
  }

  #showCount(): void {
    const query = this.#input.value.trim();
    this.#root.dataset['state'] =
      query === '' ? 'empty' : this.#matches.length === 0 ? 'none' : 'found';
    this.#count.textContent =
      query === ''
        ? ''
        : this.#matches.length === 0
          ? 'No matches'
          : this.#current >= 0
            ? `${this.#current + 1} of ${this.#matches.length}`
            : `${this.#matches.length} found`;
  }
}
