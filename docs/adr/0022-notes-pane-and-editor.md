# ADR-0022 — A notes pane, a Markdown editor, and files in notes

**Status:** accepted · **Date:** 2026-11-03 · **Touches one-way door #1** (what a note may say)

## Context

Notes were a text box inside the details panel: cramped, gone whenever the
panel was, and plain - bold, italic, links and checklists by toolbar, a
rendered preview, nothing pasted in. The author wanted the panel optional, a
full Markdown editor with a rendered view, and pictures and files pasted into
a note where they belong.

## Decision

**The notes get their own pane**, beside the map and independent of the
details panel: Notes (Alt+N, the toolbar) opens and closes it, it is resized
by its left edge, and its width, its mode and whether it is open are
remembered. The details panel is optional and starts hidden.

**The editor is CodeMirror 6** (MIT; `@codemirror/state`, `view`, `commands`,
`language`, `lang-markdown`, `@lezer/highlight`, `@lezer/markdown`), editing
the Markdown itself with live preview - Obsidian's approach:

- The note stays the text its writer typed, character for character. A
  WYSIWYG editor (Milkdown, TipTap) keeps a document model and writes Markdown
  back out of it in its own style - `*` as `_`, lists respaced - so an agent
  and `diff_since` would see changes nobody made.
- Away from the cursor, marks that only say how text looks step aside: `#`,
  `**`, `~~`, backticks, a link's address. A task's `[ ]` is a box to tick.
  The map's own files show: a picture as itself, any other file as a chip.
- Lists continue on Enter; Ctrl+B, I, K, E and Shift+X format; undo is the
  editor's while typing, and the map's for each committed pause.
- **Read** is the note rendered by the same safe renderer as before - fixed
  tags, DOM calls only, raw HTML as text, links only `http(s)` and `mailto`,
  web pictures never loaded.

**A note refers to the map's files as `asset:<sha256>`** - a picture
`![tiles.png](asset:…)`, any other file `[Quote.pdf](asset:…)`. The files are
the same content-named files in `assets/` as a topic's picture and
attachments (ADR-0020), written before the note names them; where the link
stands in the note is where the file is. Plain Markdown, so a text editor or
an agent reads it as a link. A save keeps every file a note names, as it does
a picture's; Save as takes them along.

- Pasting or dropping files into the editor puts them in `assets/` and
  writes the links at the cursor, on lines of their own. A picture is decided
  from its bytes - PNG, JPEG, GIF, WebP, never SVG - and anything else is a
  file; the limits are ADR-0020's.
- Only an exact `asset:` + 64 lowercase hex digits is a file of the map;
  nothing else becomes a picture or a file. A picture is shown from an object
  URL of its own bytes with the type its bytes say. A file is never opened:
  its chip saves a copy, as an attachment's does.
- A linked map shown in place shows its notes read only, and names its files
  without showing them: they are in its own folder.

## Consequences

- **Seven direct dependencies**, all MIT, pinned; with what they bring, 22
  packages. CodeMirror's markdown mode also brings its HTML, CSS and
  JavaScript modes, for highlighting code inside a note.
- The old text box, its toolbar and its formatting helpers are gone.
- **Not yet:** a table drawn as a table while writing (it is in Read), a
  task ticked from Read, and pictures resized in a note.
