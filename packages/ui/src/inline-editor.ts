/**
 * The in-canvas text editor.
 *
 * A canvas cannot hold a caret, so editing a topic means putting a real
 * `<textarea>` over the exact rectangle the label is drawn in and taking it
 * away again on commit. The alternative this replaces was `window.prompt`,
 * which is modal, loses the map, and cannot show the text in context.
 *
 * It positions itself with `textBoxOf`, the same function the renderer uses to
 * place the label, so the two cannot disagree about where the text sits.
 */
import type { Theme } from '@mapora/render';

/** Ctrl/Cmd chords that edit text, and so belong to the textarea, not the app. */
const TEXT_CHORDS = new Set([
  'a',
  'c',
  'v',
  'x',
  'z',
  'y',
  'arrowleft',
  'arrowright',
  'backspace',
  'delete',
  'home',
  'end',
]);

/** Where to put the editor, in CSS pixels relative to the canvas's parent. */
export interface EditorPlacement {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
  readonly lineHeight: number;
  /** The renderer's space between text and box edge, so the text lines up. */
  readonly padX: number;
  readonly padY: number;
}

/** The editor's border, inside its box (`box-sizing: border-box`). */
const BORDER = 2;

export class InlineEditor {
  readonly #container: HTMLElement;
  #element: HTMLTextAreaElement | undefined;
  /** Guards against commit-then-blur firing the callback twice. */
  #settled = true;
  #done: ((text: string | null) => void) | undefined;
  /** The label area's height: the editor never shrinks below it. */
  #baseHeight = 0;

  constructor(container: HTMLElement) {
    this.#container = container;

    // An absolutely positioned child needs a positioned ancestor. Both hosts
    // already set this, but a library that silently lands the editor in the
    // page's top-left corner when they forget is worse than one that fixes it.
    if (getComputedStyle(container).position === 'static') {
      container.style.position = 'relative';
    }
  }

  get isOpen(): boolean {
    return this.#element !== undefined;
  }

  open(
    placement: EditorPlacement,
    text: string,
    theme: Theme,
    done: (text: string | null) => void,
    /**
     * `all` to rename - the first keystroke replaces the name. `end` when
     * the text is already the start of what is being typed (type-to-edit), so
     * the next keystroke adds to it rather than replacing it.
     */
    caret: 'all' | 'end' = 'all',
  ): void {
    this.close();

    const element = document.createElement('textarea');
    element.value = text;
    element.spellcheck = false;
    element.rows = 1;
    // Base direction from the text itself, as an RTL reader expects. Inherited
    // from the page it is LTR, which puts the full stop of an Arabic or Hebrew
    // sentence on the wrong end and walks the caret the wrong way.
    element.dir = 'auto';
    Object.assign(element.style, {
      position: 'absolute',
      margin: '0',
      border: `${BORDER}px solid ${theme.selectedStroke}`,
      borderRadius: '6px',
      background: theme.nodeFill,
      color: theme.text,
      fontFamily: theme.fontFamily,
      textAlign: 'center',
      resize: 'none',
      overflow: 'hidden',
      outline: 'none',
      boxSizing: 'border-box',
      zIndex: '10',
    });

    element.addEventListener('keydown', (event) => {
      // Enter commits. Not a newline: a topic's text is one line today, and
      // Shift+Enter is left free for when rich text arrives.
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        this.#settle(element.value);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        this.#settle(null);
        return;
      }
      // An app command mid-edit - Ctrl+S above all - finishes the edit FIRST
      // and then carries on to the host. Swallowing it would make Ctrl+S do
      // nothing; letting it through untouched would be worse, saving the file
      // without the text on screen. The commit runs synchronously, so the
      // document is updated before the event reaches the host's listener.
      if ((event.ctrlKey || event.metaKey) && !TEXT_CHORDS.has(event.key.toLowerCase())) {
        this.#settle(element.value);
        return;
      }
      // Everything else belongs to the text. The textarea sits outside the
      // canvas, so the map's own shortcuts cannot see it, but a host's
      // window-level listener can, and a plain key there should not fire while
      // someone is typing.
      event.stopPropagation();
    });

    // Clicking away keeps what you typed. Losing an edit to a stray click is
    // the kind of thing that stops you trusting the editor.
    element.addEventListener('blur', () => this.#settle(element.value));

    // Typing past the box's last line grows the editor, rather than scrolling
    // the first line out of sight. The box itself catches up on commit.
    element.addEventListener('input', () => this.#grow());

    this.#element = element;
    this.#done = done;
    this.#settled = false;
    this.#container.append(element);
    this.place(placement);

    element.focus();
    const length = element.value.length;
    element.setSelectionRange(caret === 'all' ? 0 : length, length);
  }

  /** Follow the node when the camera moves. */
  place(placement: EditorPlacement): void {
    const element = this.#element;
    if (element === undefined) return;
    element.style.left = `${placement.left}px`;
    element.style.top = `${placement.top}px`;
    element.style.width = `${placement.width}px`;
    element.style.fontSize = `${placement.fontSize}px`;
    element.style.lineHeight = `${placement.lineHeight}px`;
    // The renderer's padding less the border, so the first line of typed text
    // sits where the first drawn line sat.
    element.style.padding = `${Math.max(0, placement.padY - BORDER)}px ${Math.max(0, placement.padX - BORDER)}px`;
    this.#baseHeight = placement.height;
    this.#grow();
  }

  #grow(): void {
    const element = this.#element;
    if (element === undefined) return;
    element.style.height = `${this.#baseHeight}px`;
    if (element.scrollHeight > element.clientHeight) {
      element.style.height = `${element.scrollHeight + 2 * BORDER}px`;
    }
  }

  close(): void {
    const element = this.#element;
    this.#element = undefined;
    this.#done = undefined;
    this.#settled = true;
    element?.remove();
  }

  #settle(text: string | null): void {
    if (this.#settled) return;
    this.#settled = true;
    const done = this.#done;
    this.close();
    done?.(text);
  }
}
