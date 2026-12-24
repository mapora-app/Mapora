# ADR-0021 — Two writers on one map, and the first agent tools

**Status:** accepted · **Date:** 2026-11-02 · **One-way doors #1 (the container) and #4 (the agent API)**

## Context

M2 begins with an agent and a person on the same map - the reason the CRDT
has been in since M1. The agent runs as its own process (`mapora mcp`),
the person in the app; both write the same `.mapora` folder.

Before this, that lost work. A save wrote "the generation after the one I
last saw" over `crdt/state.loro`, so a second writer's save in between was
replaced whole: its changes were in the files overwritten and nowhere in
what overwrote them. A first attempt - read meta.json first, merge if it
moved, read it back after and go again if overtaken - was tested with two
saves racing, and failed: the writer whose files land last never sees that
it replaced someone, and the one replaced had already checked and stopped.
A folder has no compare-and-swap, so no amount of checking closes that.

Separately, the app used the CRDT peer id `1` in every session. Two windows,
or the laptop and the desktop syncing a folder, would have collided.

## Decision

**The merge state is never overwritten.** Every save writes its writer's
whole merge state to a NEW file, `crdt/<writer>-<n>-<doc>.loro` - the
writer's peer id, its save count, and the first 16 hex digits of the hash of
the `document.json` saved with it. The map is all of those files merged;
merging is commutative and idempotent, so who saved first does not matter. A
writer removes only files it has already taken in, and only after its own
new file - holding everything they held - is committed. A file is never
rewritten, so one a writer has read cannot change under it. The old single
`crdt/state.loro` is still read, and replaced on the first save.

- **`meta.json` names the merge state saved with it** (`crdtState`). A newer
  save whose meta names none - the CLI keeps no merge state - is refused
  rather than overwritten, since nothing could be merged with it.
- **`document.json` can be one writer behind.** Every save writes it, and with
  two writers the last to rename it may not have seen the other's last save.
  So a reader rebuilds the document from the merged state; `document.json`
  stays the file a third party reads, exact as of the latest save it holds.
- **"Edited outside Mapora" means a person edited it**: `document.json`
  matches neither `meta.json` nor any merge state's document hash. Otherwise
  one writer's `document.json` beside another's `meta.json` would read as a
  person's edit, and replaying it would undo the other writer's changes.
- **Staged files and journal records carry the writer**, and a save removes
  only its own journal record, never another writer's in-flight one.
- **Every session has its own random 52-bit peer id.**
- **The open app takes in other writers' saves** every 3 seconds while in
  view, and on focus: the map updates, and it is not counted as an edit of
  the session's - nothing to undo, nothing unsaved.

**The first agent tools** (`@mapora/agent`, version 1.0.0), over MCP on
stdio by `mapora mcp <map.mapora> --agent <name> [--read-only]`:

- Read: `get_outline(depth?, budget?, from?)` - the docs/03 projection, read
  only, budgeted, with an explicit continuation; `get_topic(id)`;
  `diff_since(rev)` - each change, and who made it.
- Write: `add_topics` (nested), `update_topic`, `move_topic`,
  `delete_topics`, `link_topics`, `undo_my_session`.

ADR-0012's rules, as built:

1. **`baseRev`** is the CRDT's version vector, as text. A write is refused -
   with the current rev and what changed - when a topic it touches was
   changed by someone else since `baseRev`. Not any change anywhere: with a
   person typing, an agent would never get a write in. A delete touches
   everything it would remove, so a subtopic added since stops it.
2. **Idempotency keys** are kept for the server's life: a retry returns what
   the first call returned; the same key for a different write is refused.
   A key does not survive a restart of the server.
3. **Atomic**: one tool call is one core batch.
4. **No geometry**: no tool has a way to say where, how big or what colour.
5. **Provenance** is the `--agent` name, stamped by core; no argument can set it.
6. **Budgeted reads** say `truncated` and where to carry on.
7. **The envelope**: map content inside `<mapora:content nonce=… trust=
"untrusted-user-data">`, with a fresh 96-bit nonce per response and every
   `<`, `>`, `&` in it as an entity; the server's own words outside it. The
   projection escapes `\`, `{`, `}` and line breaks in names and notes, so a
   name cannot start a topic or add attributes.
8. **Scope** is the command line: one map - the store reaches nothing outside
   its folder - one name, read or write.

**Merge state is seeded once.** Two writers that each build merge state
from the same `document.json` start two histories, and merged they would
put every topic in twice, under two central topics. So `mapora import`
seeds the merge state itself - every writer then joins one history - and a
writer refuses to take in a state from another history (checked on a copy:
merged, would it still be one tree?), saying the map must be reopened. On
opening, states that are not one history are set aside and the merge state
is rebuilt from `document.json`, the last complete save, with a warning.
Found while connecting the first real map: it had been imported by the CLI,
which kept no merge state, and both the app and the agent would have seeded
their own.

## Consequences

- **The container changes shape**, additively: `crdt/` holds several files;
  `meta.json` may name one. A reader that knows only `state.loro` sees no
  merge state in a new container and rebuilds from `document.json`, which is
  what it would do with a container written by the CLI.
- **A hand edit made while a map is open is still overwritten** by the next
  save, as before: the live merge watches merge state, not `document.json`.
- **Not built yet:** suggest mode, the comment channel, the red-team corpus in
  CI, typed tags and markers through the tools, and idempotency keys that
  survive a restart. The rollback undoes the session's own edits through
  core's actor-and-session undo, keeping everyone else's.
