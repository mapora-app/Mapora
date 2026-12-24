# ADR-0020 — Images and attachments: files in the map's folder, named by their content

**Status:** accepted · **Date:** 2026-11-02 · **One-way door #1** (the format)

## Context

MindManager topics carry a picture and attached files, and a map that cannot
hold them does not replace it. Three things had to be decided:

1. Where the bytes live - the file, or beside it.
2. How a topic refers to them, which is the irreversible part.
3. What the app does with a file from a map someone sent you. A picture is
   drawn, and an attachment is opened - and both came from a stranger.

## Decision

**The bytes live in the container, in `assets/`, each named by the SHA-256 of
its contents** - `assets/3a7bd3e2…` (64 hex digits, no extension). The
document only refers to them:

```json
"image": { "sha256": "3a7b…", "type": "image/png", "width": 240, "height": 160 },
"attachments": [{ "name": "Plan.pdf", "sha256": "9f86…", "type": "application/pdf", "size": 48213 }]
```

- **Not in `document.json`.** Base64 would swell the file every save writes,
  every diff shows, every agent reads and the CRDT carries. A map's text
  should stay small whatever it has attached.
- **Named by content**, so a file is written once however many topics use
  it; a file is never changed, only added, which makes it safe to write
  outside the commit protocol; and what is read can be checked. Every read is
  hashed, and a file that does not match its name is treated as missing,
  never shown. A name is only a claim until it is checked: adding a file
  whose name is already there reads that copy first, and writes it again if
  it was changed behind the app's back. (Found by testing exactly that: the
  first version trusted the name, and re-adding the picture left it
  missing.)
- **Written before anything refers to it.** A file goes in through a
  temporary name and a rename, then the topic is changed. A crash between the
  two leaves an unused file, never a topic pointing at nothing. A map not yet
  saved as a folder keeps its files in memory and writes them first on its
  first save; Save as copies the files the map uses.
- **Never deleted automatically.** Undo can bring back a topic's image, and
  another device syncing the folder may refer to a file whose document change
  has not arrived yet. Removing an image or attachment takes it off the topic;
  the bytes stay in `assets/` until a clean-up that knows about both, which is
  not built. Said plainly because it matters for anything sensitive.

**An image is PNG, JPEG, GIF or WebP, decided from its first bytes**, not its
name or the type it claims. Not SVG: an SVG is a document that can carry
script and fetch from the network, and nothing a map holds should do either.
At most 20 MB. `width` and `height` are the size it is SHOWN at, in world
units, so laying out a map never waits for a picture to decode - the layout
is synchronous and pure.

**An attachment is any file up to 100 MB, and is never opened by the app.**
"Save a copy" writes it where you choose, always as an opaque download, so a
stranger's `report.html` is never rendered inside the app, where it would run
with the app's access to your maps. Its `type` is recorded to show, never used
to decide how to open it. Its `name` is shown as text and offered as the
file name; it must be a plain name - no path separators, no control
characters.

## Consequences

- **Format 0.5.0.** Two optional keys on a topic, in the schema, the
  serialiser's key order and the CRDT's node data, last writer wins like a
  topic's other fields: two people attaching different files to one topic at
  the same moment keep one list, not both.
- **Printing draws images**; a printout embeds them.
- **Not carried by a linked map shown in place** (ADR-0019 addendum): its
  files are in its own folder. Shown topics come without their image and
  attachments rather than with a broken one.
- **Copying a topic to another map** carries the reference, not the file:
  there it shows as missing. Copying files across maps is not built.
- **MindManager's images and attachments are not imported yet** - the
  corpus has no map with one to test against.
