/**
 * Every key on one sheet - F1, Ctrl+/, or the toolbar's "?". It replaces a
 * strip of hints that sat over the map for good, named a third of the keys,
 * and could not be got rid of.
 *
 * Built from data the commands supply (see `commands.ts`), so a key listed
 * here is the key that is bound. A modal `<dialog>`: Escape and a click
 * outside close it, and while it is open nothing behind it takes the keys.
 */

/** One line: its keys - each an alternative - and what they do. */
export interface ShortcutEntry {
  readonly keys: readonly string[];
  readonly does: string;
}

export interface ShortcutSection {
  readonly title: string;
  readonly entries: readonly ShortcutEntry[];
}

export class ShortcutSheet {
  readonly #dialog: HTMLDialogElement;

  /** `onClose`: where the keyboard goes back to - the map. */
  constructor(sections: readonly ShortcutSection[], onClose: () => void) {
    const dialog = document.createElement('dialog');
    dialog.className = 'sheet shortcuts';
    dialog.setAttribute('aria-labelledby', 'shortcuts-title');

    const head = document.createElement('div');
    head.className = 'sheet-head';
    const title = document.createElement('h2');
    title.id = 'shortcuts-title';
    title.textContent = 'Keyboard shortcuts';
    const close = document.createElement('button');
    close.className = 'tool';
    close.textContent = 'Close';
    close.title = 'Close (Esc)';
    close.addEventListener('click', () => dialog.close());
    head.append(title, close);

    const body = document.createElement('div');
    body.className = 'sheet-body';
    for (const section of sections) {
      const part = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = section.title;
      const list = document.createElement('dl');
      for (const entry of section.entries) {
        const keys = document.createElement('dt');
        entry.keys.forEach((key, i) => {
          if (i > 0) keys.append(' ');
          // "drag", "wheel", "click a link": a gesture, not a key to press.
          const gesture = /^[a-z]/.test(key) && key.length > 1;
          const mark = document.createElement(gesture ? 'span' : 'kbd');
          if (gesture) mark.className = 'gesture';
          mark.textContent = key;
          keys.append(mark);
        });
        const does = document.createElement('dd');
        does.textContent = entry.does;
        list.append(keys, does);
      }
      part.append(heading, list);
      body.append(part);
    }

    dialog.append(head, body);
    // A click on the backdrop lands on the dialog itself, outside its box.
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      const inside =
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom;
      if (!inside) dialog.close();
    });
    dialog.addEventListener('close', onClose);
    document.body.append(dialog);
    this.#dialog = dialog;
  }

  get isOpen(): boolean {
    return this.#dialog.open;
  }

  open(): void {
    if (!this.#dialog.open) this.#dialog.showModal();
  }

  close(): void {
    this.#dialog.close();
  }
}
