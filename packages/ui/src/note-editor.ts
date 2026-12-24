/**
 * A note's editor: Markdown, styled as it is typed - CodeMirror 6, the way
 * Obsidian edits. See ADR-0022.
 *
 * The note stays the Markdown its writer typed, character for character: no
 * editor model in between that would rewrite `*` as `_` or respace a list, so
 * what an agent reads and what `diff_since` reports is what was written.
 *
 * Live preview: away from the cursor, the marks that only say how text looks
 * - `#`, `**`, `~~`, backticks, a link's address - step aside, a task's box is
 * a box to tick, and the map's own files show: a picture as itself, any other
 * file as a chip to save. Put the cursor on the line and the Markdown is back.
 *
 * Pasting or dropping files puts them with the map (the host's `onFiles`) and
 * writes where they are into the note - `![photo.png](asset:…)`.
 */
import { assetOf } from '@mapora/core';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import {
  Annotation,
  Compartment,
  EditorState,
  Transaction,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  highlightSpecialChars,
  WidgetType,
  keymap,
  placeholder,
  type Command,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';

export interface NoteEditorOptions {
  readonly parent: HTMLElement;
  /** The note changed by typing - not by `setText`. */
  readonly onChange: (text: string) => void;
  readonly onBlur: () => void;
  /** Escape: back to the map. */
  readonly onEscape: () => void;
  /** Files pasted or dropped: put them with the map; the Markdown to write for them, or nothing. */
  readonly onFiles: (files: readonly File[]) => Promise<string | undefined>;
  /** A picture of the map's, to show where the note names it. */
  readonly picture: (sha256: string, alt: string) => HTMLElement;
  /** A file of the map's, as a chip to save it. */
  readonly file: (sha256: string, label: string) => HTMLElement;
}

/** Marks a change made by `setText`: the document's, not the writer's. */
const fromDocument = Annotation.define<boolean>();

/** How each part of the Markdown looks while it is being written. */
const LOOK = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.45em', fontWeight: '650' },
  { tag: tags.heading2, fontSize: '1.25em', fontWeight: '650' },
  { tag: tags.heading3, fontSize: '1.1em', fontWeight: '650' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: '650' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  {
    tag: tags.monospace,
    fontFamily: 'ui-monospace, Consolas, monospace',
    fontSize: '0.92em',
  },
  { tag: tags.link, color: 'var(--ok)', textDecoration: 'underline' },
  { tag: tags.url, color: 'var(--muted)' },
  { tag: tags.quote, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [tags.processingInstruction, tags.contentSeparator], color: 'var(--muted)' },
  { tag: tags.list, color: 'var(--muted)' },
]);

class PictureWidget extends WidgetType {
  readonly sha256: string;
  readonly alt: string;
  readonly make: NoteEditorOptions['picture'];
  constructor(sha256: string, alt: string, make: NoteEditorOptions['picture']) {
    super();
    this.sha256 = sha256;
    this.alt = alt;
    this.make = make;
  }
  override eq(other: PictureWidget): boolean {
    return other.sha256 === this.sha256 && other.alt === this.alt;
  }
  toDOM(): HTMLElement {
    return this.make(this.sha256, this.alt);
  }
}

class FileWidget extends WidgetType {
  readonly sha256: string;
  readonly label: string;
  readonly make: NoteEditorOptions['file'];
  constructor(sha256: string, label: string, make: NoteEditorOptions['file']) {
    super();
    this.sha256 = sha256;
    this.label = label;
    this.make = make;
  }
  override eq(other: FileWidget): boolean {
    return other.sha256 === this.sha256 && other.label === this.label;
  }
  toDOM(): HTMLElement {
    return this.make(this.sha256, this.label);
  }
  /** Its clicks are its own: saving the file, not moving the cursor into the link. */
  override ignoreEvent(): boolean {
    return true;
  }
}

class TaskWidget extends WidgetType {
  readonly checked: boolean;
  readonly at: number;
  constructor(checked: boolean, at: number) {
    super();
    this.checked = checked;
    this.at = at;
  }
  override eq(other: TaskWidget): boolean {
    return other.checked === this.checked && other.at === this.at;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-task';
    box.checked = this.checked;
    box.setAttribute('aria-label', this.checked ? 'Done' : 'Not done');
    box.addEventListener('mousedown', (event) => event.preventDefault());
    box.addEventListener('click', () => {
      // `[ ]` <-> `[x]`: the character between the brackets.
      view.dispatch({
        changes: { from: this.at + 1, to: this.at + 2, insert: this.checked ? ' ' : 'x' },
      });
    });
    return box;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/** Marks that only say how text looks: hidden away from the cursor. */
const HIDDEN_MARKS = new Set([
  'HeaderMark',
  'EmphasisMark',
  'StrikethroughMark',
  'CodeMark',
]);

function livePreview(options: NoteEditorOptions) {
  const build = (view: EditorView): DecorationSet => {
    const { state } = view;
    const ranges: Range<Decoration>[] = [];
    // A part of the note under the cursor - or the selection - shows its
    // Markdown; with the editor not in use, none does.
    const touched = (from: number, to: number) =>
      view.hasFocus && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
    const lineOf = (pos: number) => state.doc.lineAt(pos);
    const onCursorLine = (from: number, to: number) =>
      touched(lineOf(from).from, lineOf(to).to);

    for (const { from, to } of view.visibleRanges) {
      syntaxTree(state).iterate({
        from,
        to,
        enter: (node) => {
          const name = node.name;
          if (HIDDEN_MARKS.has(name)) {
            if (onCursorLine(node.from, node.to)) return;
            // A heading's mark takes the space after it with it.
            const end =
              name === 'HeaderMark' && state.doc.sliceString(node.to, node.to + 1) === ' '
                ? node.to + 1
                : node.to;
            // Fenced code keeps its fences: hiding them would hide where it starts.
            if (name === 'CodeMark' && node.node.parent?.name === 'FencedCode') return;
            if (end > node.from)
              ranges.push(Decoration.replace({}).range(node.from, end));
            return;
          }
          if (name === 'TaskMarker') {
            if (onCursorLine(node.from, node.to)) return;
            const text = state.doc.sliceString(node.from, node.to);
            ranges.push(
              Decoration.replace({
                widget: new TaskWidget(/x/i.test(text), node.from),
              }).range(node.from, node.to),
            );
            return;
          }
          if (name === 'Image' || name === 'Link') {
            const url = node.node.getChild('URL');
            const href = url === null ? '' : state.doc.sliceString(url.from, url.to);
            const asset = assetOf(href);
            if (touched(node.from, node.to)) return false;
            const marks = node.node.getChildren('LinkMark');
            const labelFrom = marks[0]?.to ?? node.from;
            const labelTo = marks[1]?.from ?? labelFrom;
            // Its words as they read: Markdown's backslash escapes taken off.
            const label = state.doc
              .sliceString(labelFrom, labelTo)
              .replace(/\\(.)/g, '$1');
            if (asset !== undefined) {
              const widget =
                name === 'Image'
                  ? new PictureWidget(asset, label, options.picture)
                  : new FileWidget(asset, label, options.file);
              ranges.push(Decoration.replace({ widget }).range(node.from, node.to));
              return false;
            }
            // A web link reads as its words; the address shows on the cursor's line.
            if (
              name === 'Link' &&
              marks.length >= 2 &&
              !onCursorLine(node.from, node.to)
            ) {
              ranges.push(Decoration.replace({}).range(node.from, labelFrom));
              ranges.push(Decoration.replace({}).range(labelTo, node.to));
            }
            return false;
          }
          return undefined;
        },
      });
    }
    return Decoration.set(ranges, true);
  };

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.focusChanged
        ) {
          this.decorations = build(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/** Wrap the selection in `mark` - or take it off, when it is already wrapped. */
function wrapWith(mark: string): Command {
  return (view) => {
    const { from, to } = view.state.selection.main;
    const before = view.state.doc.sliceString(from - mark.length, from);
    const after = view.state.doc.sliceString(to, to + mark.length);
    if (before === mark && after === mark) {
      view.dispatch({
        changes: [
          { from: from - mark.length, to: from },
          { from: to, to: to + mark.length },
        ],
        selection: { anchor: from - mark.length, head: to - mark.length },
      });
      return true;
    }
    view.dispatch({
      changes: [
        { from, insert: mark },
        { from: to, insert: mark },
      ],
      selection: { anchor: from + mark.length, head: to + mark.length },
    });
    return true;
  };
}

const makeLink: Command = (view) => {
  const { from, to } = view.state.selection.main;
  const text = view.state.doc.sliceString(from, to) || 'link';
  const insert = `[${text}](https://)`;
  view.dispatch({
    changes: { from, to, insert },
    // The address, ready to type over.
    selection: { anchor: from + text.length + 3, head: from + insert.length - 1 },
  });
  return true;
};

export class NoteEditor {
  readonly view: EditorView;
  readonly #editable = new Compartment();

  constructor(options: NoteEditorOptions) {
    const take = (files: readonly File[], view: EditorView): void => {
      void options.onFiles(files).then((markdownText) => {
        if (markdownText === undefined) return;
        const { from, to } = view.state.selection.main;
        // On lines of their own: a picture in the middle of a sentence is
        // neither a picture nor a sentence.
        const line = view.state.doc.lineAt(from);
        const before = from > line.from ? '\n' : '';
        const after = to < view.state.doc.lineAt(to).to ? '\n' : '';
        const insert = `${before}${markdownText}${after}`;
        view.dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + before.length + markdownText.length },
          scrollIntoView: true,
        });
      });
    };
    this.view = new EditorView({
      parent: options.parent,
      state: EditorState.create({
        doc: '',
        extensions: [
          history(),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(LOOK),
          livePreview(options),
          EditorView.lineWrapping,
          // Characters that do not show, shown: CodeMirror marks controls,
          // zero-width and direction characters already; these add the
          // invisible tag characters, variation-selector runs' supplement and
          // the blank Hangul fillers an instruction can hide in.
          highlightSpecialChars({
            addSpecialChars:
              /[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}\u115F\u1160\u3164\uFFA0]/u,
          }),
          placeholder(
            'Write a note - Markdown: # heading, **bold**, - list, [ ] task. Paste or drop pictures and files.',
          ),
          this.#editable.of(EditorView.editable.of(true)),
          keymap.of([
            { key: 'Escape', run: () => (options.onEscape(), true) },
            { key: 'Mod-b', run: wrapWith('**') },
            { key: 'Mod-i', run: wrapWith('*') },
            { key: 'Mod-k', run: makeLink },
            { key: 'Mod-Shift-x', run: wrapWith('~~') },
            { key: 'Mod-e', run: wrapWith('`') },
            ...markdownKeymap,
            ...historyKeymap,
            ...defaultKeymap,
            indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (update.transactions.some((t) => t.annotation(fromDocument) === true))
              return;
            options.onChange(update.state.doc.toString());
          }),
          EditorView.domEventHandlers({
            paste: (event, view) => {
              const files = [...(event.clipboardData?.files ?? [])];
              if (files.length === 0) return false;
              event.preventDefault();
              take(files, view);
              return true;
            },
            drop: (event, view) => {
              const files = [...(event.dataTransfer?.files ?? [])];
              if (files.length === 0) return false;
              event.preventDefault();
              const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
              if (at !== null) view.dispatch({ selection: { anchor: at } });
              take(files, view);
              return true;
            },
            blur: () => {
              options.onBlur();
              return false;
            },
          }),
        ],
      }),
    });
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  get focused(): boolean {
    return this.view.hasFocus;
  }

  /** Show `text` - the document's - without it counting as typing, and without its own undo step. */
  setText(text: string): void {
    if (text === this.text) return;
    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: text },
      annotations: [fromDocument.of(true), Transaction.addToHistory.of(false)],
    });
  }

  setEditable(editable: boolean): void {
    this.view.dispatch({
      effects: this.#editable.reconfigure(EditorView.editable.of(editable)),
    });
  }

  /** The cursor at the end, ready to write. */
  focusEnd(): void {
    this.view.focus();
    this.view.dispatch({ selection: { anchor: this.view.state.doc.length } });
  }

  destroy(): void {
    this.view.destroy();
  }
}
