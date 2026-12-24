/**
 * The notes pane: the selected topic's note, written and read, beside the map
 * - whether the details panel is shown or not (ADR-0022).
 *
 * Write is the live-preview editor (`note-editor.ts`); Read is the note as it
 * reads, through the same safe renderer as everywhere else, with the map's
 * own pictures shown and its files offered to save. A topic shown from a
 * linked map is read only - its note is that map's to change.
 *
 * A note commits when typing pauses and when the editor loses focus - one
 * undo step per pause, as before - and never under the writer's cursor: what
 * they are typing is newer than the document.
 */
import {
  assetHref,
  revealInvisible,
  type MaporaDocument,
  type Operation,
  type Topic,
  type TopicId,
} from '@mapora/core';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_BYTES,
  attachmentName,
  imageTypeOf,
  sizeLabel,
} from './file-kinds.ts';
import { buildMarkdown, type NoteFiles } from './markdown-dom.ts';
import { markdownTree } from './markdown.ts';
import { NoteEditor } from './note-editor.ts';
import { PictureUrls } from './picture-urls.ts';
import { saveCopy } from './save-copy.ts';
import { noteMarkdown, setNote } from './topic-edits.ts';

/** What the pane needs of the map view. */
export interface NotesView {
  readonly document: MaporaDocument;
  /** Changes whenever a map is opened - the pictures read are that map's. */
  readonly openCount: number;
  readonly selected: TopicId | undefined;
  run(operations: readonly Operation[]): boolean;
  focus(): void;
  shownTopic(id: TopicId): { readonly topic: Topic; readonly href: string } | undefined;
  readonly takesFiles: boolean;
  readFile(name: string): Promise<Uint8Array | undefined>;
  keepFile(bytes: Uint8Array): Promise<string | undefined>;
}

type Mode = 'write' | 'read';

const SHOWN_KEY = 'mapora.notes';
const WIDTH_KEY = 'mapora.notes.width';
const MODE_KEY = 'mapora.notes.mode';
/** Pause in typing after which the note is committed - one undo step per pause. */
const NOTE_PAUSE_MS = 800;
const MIN_WIDTH = 260;
const DEFAULT_WIDTH = 420;

function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // blocked storage: defaults, for this window
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // remembered for this window only
  }
}

/** A file's name as a link's words: brackets and backslashes escaped, one line. */
function linkLabel(name: string): string {
  return name.replace(/[\\[\]]/g, (c) => `\\${c}`).replace(/[\r\n]+/g, ' ');
}

function button(text: string, title: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = text;
  b.title = title;
  return b;
}

export class NotesPane {
  readonly #root: HTMLElement;
  readonly #view: NotesView;
  readonly #editor: NoteEditor;
  readonly #editorHost = document.createElement('div');
  readonly #read = document.createElement('div');
  readonly #title = document.createElement('h2');
  readonly #hint = document.createElement('div');
  readonly #write = button('Write', 'Write the note (Alt+N)');
  readonly #reading = button('Read', 'Show the note as it reads');
  readonly #close = button('✕', 'Hide the notes');

  #id: TopicId | undefined = undefined;
  #shownDoc: MaporaDocument | undefined = undefined;
  #pending = false;
  #timer: ReturnType<typeof setTimeout> | undefined = undefined;
  #mode: Mode = remembered(MODE_KEY) === 'read' ? 'read' : 'write';
  /** Pictures read for showing, as object URLs, for the map they are from. */
  readonly #pictures = new PictureUrls((sha256) =>
    this.#view.readFile(sha256).then((bytes) => {
      const type = bytes === undefined ? undefined : imageTypeOf(bytes);
      if (bytes === undefined || type === undefined) return undefined;
      return URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
    }),
  );

  constructor(root: HTMLElement, view: NotesView) {
    this.#root = root;
    this.#view = view;
    root.setAttribute('aria-label', 'Notes');
    this.#title.className = 'notes-title';
    this.#hint.className = 'link-hint';
    this.#editorHost.className = 'notes-editor';
    this.#read.className = 'md-preview notes-read';
    this.#close.setAttribute('aria-label', 'Hide the notes');

    const resize = document.createElement('div');
    resize.className = 'notes-resize';
    resize.title = 'Drag to make the notes wider or narrower';
    const head = document.createElement('div');
    head.className = 'notes-head';
    const modes = document.createElement('div');
    modes.className = 'notes-modes';
    modes.append(this.#write, this.#reading);
    head.append(this.#title, modes, this.#close);
    root.replaceChildren(resize, head, this.#hint, this.#editorHost, this.#read);

    this.#editor = new NoteEditor({
      parent: this.#editorHost,
      onChange: () => {
        this.#pending = true;
        if (this.#timer !== undefined) clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.flush(), NOTE_PAUSE_MS);
      },
      onBlur: () => this.flush(),
      onEscape: () => {
        this.flush();
        this.#view.focus();
      },
      onFiles: (files) => this.#take(files),
      picture: (sha256, alt) => this.#picture(sha256, alt),
      file: (sha256, label) => this.#file(sha256, label),
    });

    this.#write.addEventListener('click', () => this.#setMode('write', true));
    this.#reading.addEventListener('click', () => this.#setMode('read', false));
    this.#close.addEventListener('click', () => {
      this.visible = false;
      this.#view.focus();
    });
    this.#read.addEventListener('dblclick', () => this.#setMode('write', true));

    const width = Number(remembered(WIDTH_KEY));
    this.#setWidth(Number.isFinite(width) && width >= MIN_WIDTH ? width : DEFAULT_WIDTH);
    resize.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      resize.setPointerCapture(event.pointerId);
      const startX = event.clientX;
      const startWidth = root.getBoundingClientRect().width;
      const move = (e: PointerEvent) => this.#setWidth(startWidth - (e.clientX - startX));
      const up = () => {
        resize.removeEventListener('pointermove', move);
        resize.removeEventListener('pointerup', up);
        remember(WIDTH_KEY, String(Math.round(root.getBoundingClientRect().width)));
      };
      resize.addEventListener('pointermove', move);
      resize.addEventListener('pointerup', up);
    });

    this.#root.hidden = remembered(SHOWN_KEY) !== 'shown';
  }

  get visible(): boolean {
    return !this.#root.hidden;
  }

  set visible(visible: boolean) {
    if (!visible) this.flush();
    this.#root.hidden = !visible;
    remember(SHOWN_KEY, visible ? 'shown' : 'hidden');
    if (visible) this.update(true);
  }

  /** Show the pane with the selected topic's note open to write, the cursor at its end - Notes, Alt+N. */
  open(): void {
    this.visible = true;
    this.#setMode('write', true);
  }

  /** Commit what was typed, now - before a save reads the map, or the selection moves. */
  flush(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#pending) return;
    this.#pending = false;
    const id = this.#id;
    const topic =
      id === undefined ? undefined : this.#view.document.topics.find((t) => t.id === id);
    // Gone - deleted, or another map opened: there is nothing to write it to.
    if (topic !== undefined) this.#view.run(setNote(topic, this.#editor.text));
  }

  /** Show the selection's note. Hosts call this on every status; it returns at once when nothing changed. */
  update(force = false): void {
    const id = this.#view.selected;
    if (id !== this.#id) {
      this.flush(); // into the topic it was typed for
      this.#id = id;
      force = true;
    } else if (!force && this.#view.document === this.#shownDoc) {
      return;
    }
    if (this.#root.hidden) return;
    const doc = this.#view.document;
    this.#shownDoc = doc;
    this.#pictures.showing(this.#view.openCount);

    const own = id === undefined ? undefined : doc.topics.find((t) => t.id === id);
    const shown =
      own === undefined && id !== undefined ? this.#view.shownTopic(id) : undefined;
    const topic = own ?? shown?.topic;
    this.#title.textContent =
      topic === undefined
        ? 'Notes'
        : revealInvisible(topic.text.map((run) => run.t).join('')) || 'Untitled';
    const editable = own !== undefined;
    this.#write.disabled = !editable;
    if (topic === undefined) {
      this.#editorHost.hidden = true;
      this.#read.hidden = false;
      this.#read.replaceChildren(this.#empty('Select a topic to see its note.'));
      return;
    }
    const text = noteMarkdown(topic);
    // Never under the writer's cursor: what they are typing is newer.
    if (!this.#editor.focused && !this.#pending) this.#editor.setText(text);
    this.#editor.setEditable(editable);
    const mode: Mode = editable ? this.#mode : 'read';
    this.#editorHost.hidden = mode !== 'write';
    this.#read.hidden = mode !== 'read';
    this.#write.setAttribute('aria-pressed', String(mode === 'write'));
    this.#reading.setAttribute('aria-pressed', String(mode === 'read'));
    if (mode === 'read') {
      this.#read.replaceChildren(
        ...(text.trim() === ''
          ? [
              this.#empty(
                editable ? 'No note yet. Write one - double-click here.' : 'No note.',
              ),
            ]
          : buildMarkdown(markdownTree(text), editable ? this.#noteFiles() : undefined)),
      );
    }
  }

  // ---- internals ----

  #setMode(mode: Mode, focus: boolean): void {
    this.#mode = mode;
    remember(MODE_KEY, mode);
    if (mode === 'read') this.flush();
    this.update(true);
    if (focus && mode === 'write' && !this.#write.disabled) this.#editor.focusEnd();
  }

  #setWidth(width: number): void {
    const max = Math.max(MIN_WIDTH, Math.round(window.innerWidth * 0.7));
    this.#root.style.width = `${Math.min(max, Math.max(MIN_WIDTH, Math.round(width)))}px`;
  }

  #empty(text: string): HTMLElement {
    const p = document.createElement('p');
    p.className = 'panel-empty';
    p.textContent = text;
    return p;
  }

  #noteFiles(): NoteFiles {
    return {
      picture: (sha256, alt) => this.#picture(sha256, alt),
      file: (sha256, label) =>
        this.#file(sha256, label.map((n) => n.textContent ?? '').join('')),
    };
  }

  /** Files pasted or dropped: put with the map, and the Markdown that says where they are. */
  async #take(files: readonly File[]): Promise<string | undefined> {
    this.#hint.textContent = '';
    if (!this.#view.takesFiles) {
      this.#hint.textContent = 'This map keeps no files.';
      return undefined;
    }
    const written: string[] = [];
    const refused: string[] = [];
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const picture = imageTypeOf(bytes) !== undefined && bytes.length <= MAX_IMAGE_BYTES;
      const name = attachmentName(file.name) ?? (picture ? 'picture' : 'file');
      if (!picture && bytes.length > MAX_ATTACHMENT_BYTES) {
        refused.push(
          `"${name}" is ${sizeLabel(bytes.length)} - a file can be at most ${sizeLabel(MAX_ATTACHMENT_BYTES)}.`,
        );
        continue;
      }
      const sha256 = await this.#view.keepFile(bytes);
      if (sha256 === undefined) continue;
      written.push(`${picture ? '!' : ''}[${linkLabel(name)}](${assetHref(sha256)})`);
    }
    this.#hint.textContent = refused.join(' ');
    return written.length === 0 ? undefined : written.join('\n');
  }

  /** A picture of the map's, as an element: shown once read - only ever as a picture type from its bytes. */
  #picture(sha256: string, alt: string): HTMLElement {
    const img = document.createElement('img');
    img.className = 'note-picture';
    img.alt = alt;
    if (alt !== '') img.title = alt;
    void this.#pictures.url(sha256).then((url) => {
      if (url !== undefined) {
        img.src = url;
        return;
      }
      const missing = document.createElement('span');
      missing.className = 'note-missing';
      missing.textContent = `🖼 ${alt || 'picture'} - missing from this map's folder`;
      img.replaceWith(missing);
    });
    return img;
  }

  /** A file of the map's, as a chip: a click saves a copy - never opens it (ADR-0020). */
  #file(sha256: string, written: string): HTMLElement {
    // A name from a note someone may have sent: without what does not show.
    const label = attachmentName(written) ?? '';
    const chip = button(
      `📎 ${label || 'file'}`,
      `Save a copy of ${label || 'this file'} - it is not opened here`,
    );
    chip.className = 'note-file';
    chip.addEventListener('mousedown', (event) => event.preventDefault());
    chip.addEventListener('click', () => {
      void this.#view
        .readFile(sha256)
        .then((bytes) => {
          if (bytes === undefined) {
            this.#hint.textContent = `"${label}" is missing from this map's folder.`;
            return;
          }
          return saveCopy(attachmentName(label) ?? 'file', bytes);
        })
        .catch((error: unknown) => {
          this.#hint.textContent = `That did not work: ${String(error)}`;
        });
    });
    return chip;
  }
}
