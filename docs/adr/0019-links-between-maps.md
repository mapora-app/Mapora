# ADR-0019 — Links between maps: relative paths, followed only when asked

**Status:** accepted · **Date:** 2026-11-02 · **One-way door #1** (the format)

## Context

The author keeps more than one map, and wants a topic in one to stand for
another - "Health" on the home map opening the health map - with a way back.
MindManager does this with a topic hyperlink to another `.mmap`. A map is also
a file someone may send you, so whatever a link can name, a stranger's map can
name too.

Three things had to be decided, and the first is irreversible:

1. How a link is written in the file.
2. What a link may lead to.
3. How the app gets from a link to a file it is allowed to open - which is a
   different problem in a browser and in the Tauri shell.

## Decision

**A topic carries `link: { href }`** (format 0.4.0). `href` is one of:

- **another map, by a path relative to the folder this map is in** -
  `Health.mapora`, `Work/Plan.mapora`, `../Old/Notes.mmap`. Forward slashes,
  no drive, no root, each name one Windows allows, and the last a `.mapora`
  folder or a `.mmap` file;
- **an `http` or `https` address**, or **a `mailto` address**.

Nothing else: not `file:`, not an absolute path, not `javascript:`, not a
document that is not a map. The schema's pattern, the core invariant
(`linkKind` in `core/src/links.ts`) and the shell all apply the same rule, so
an agent cannot write a link that saving would refuse, and the shell does not
trust the frontend to have checked.

**Relative, because maps that link to each other travel together.** A folder
of maps copied to another machine, synced, or moved keeps working. An
absolute path would work on one machine and be a dead link everywhere else,
and would be a map telling the app where on your disk to look.

**Followed only when a person asks**: a click on the ↗ mark the topic shows,
Ctrl+Enter, or Open in the panel or the right-click menu. Opening a map never
follows anything, and neither does an agent reading one. Back returns to the
map the link was followed from, with the topic it was on selected; the map
being left saves itself first, as it would on a pause.

**In the browser, inside one maps folder.** A page reaches only folders it was
given. Links are followed inside a folder the user chooses once - asked for
the first time a link is followed or made, remembered in IndexedDB beside the
recent maps, changeable from the foot of Recent. A link that climbs above it
is refused with a message, not followed. A map opened from outside it can
still be edited; its links say why they cannot be followed from there.

**In the desktop shell, a new command that opens only maps.** The shell's
file access is scoped to containers the user chose in a dialog. `follow_link`
starts from a map the session already opened - never a path the frontend
makes up - resolves the link lexically from that map's folder, and opens the
result only if it is a `.mapora` folder with a `meta.json` or a `.mmap` file;
that grants it, because a click on a link is the user choosing it. Choosing a
map to link to uses a dialog that returns a path and grants nothing.

## Consequences

- **Format 0.4.0.** A document with a link is stamped with it; one without
  stays where it was. One optional field on topics, in the schema, the
  serialiser's key order and the CRDT adapter's node data, last writer wins
  like a topic's other fields.
- **Web and mail links open in a new browser tab**, with `noopener`. The
  desktop shell has no opener plugin yet and says so rather than opening the
  page inside its own window.
- **The desktop half is written and not compiled**, like the rest of the
  shell (R13): two Rust commands, with unit tests for the path rule that run
  once the shell builds.
- **Not built:** importing MindManager's own hyperlinks from `.mmap` files -
  the corpus has none to test against yet.

## Addendum - showing a linked map in place (2026-11-02)

A map link can also be **shown here**: the ▸ beside its ↗, Ctrl+Shift+Enter,
or the menu, and the linked map's topics appear under the linking topic,
after its own subtopics - the linking topic standing for that map's central
topic. It is a read-only view, decided as follows:

- **A snapshot, never merged.** The map is READ - a saved one's last
  complete `document.json`, with no recovery and nothing written; a `.mmap`
  imported in memory - and grafted into a second document that is only laid
  out, drawn and hit tested. Edits, undo, saving and merging still see the
  map's own document alone, so nothing shown can be saved into it, and
  nothing done here can reach the other map's file.
- **Read-only, and said so.** Shown topics are drawn paler and dashed; every
  command that edits is off for them; the panel shows their name and note
  with "Open there", which opens their map at that topic. Folding one is
  allowed - a view's choice, kept here, not written there - and so is
  copying it.
- **Their own links are left off.** They are paths from their map's folder,
  not this one's; followed from here they would lead somewhere else.
- **Ids that cannot meet.** A shown topic's id is the linking topic's and
  its own joined by `::`, which no real id contains; its tags, markers and
  fields are renamed the same way, since their labels may mean something
  else here.
- **One level.** A shown map's own map links are not shown in turn: no
  cycle to guard against yet, and no depth limit to choose.

This is transclusion across maps in the sense of ADR-0015 - referenced, not
copied - but read-only, so none of that ADR's write rules are needed yet.
