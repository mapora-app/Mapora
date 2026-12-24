# ADR-0036 — Direct changes are recorded, to review and undo

**Status:** accepted · **Date:** 2026-12-22 · **One-way doors #1 (the format)
and #4 (the agent API)** · follows
[ADR-0033](0033-the-map-decides-and-the-app-holds-the-switch.md)

## Context

Where I let agents change a map directly, their work went in and that was
the last I saw of it: a notice said "claude changed 3 topics" and was gone.
Nothing showed what was there before. The only undo was the agent's own, of
its whole session, and only while its server ran. So direct writing meant
trusting an agent completely, or reading the map again after it.

## Decision

**A direct write is recorded in the map** (`written`, format 0.10.0): who,
when, the changes in the same shape a proposal holds, and what each replaced.
The Suggestions pane lists them under "Changed directly". Each can be kept or
undone, one at a time, a write at a time, or all at once.

- **What was there before is taken from the map**, by the operation that
  makes the change. An agent sends only the change, so it cannot misstate it.
- **An undo takes back only what still stands.** It is a new edit, made
  against the map as it is by then. A field changed again since stays, and the
  rest go back. An added topic goes only if nothing was put on it, under it or
  to it since. A deleted branch comes back to the nearest topic still there.
  Where nothing can be undone, the list says why.
- **Undo all goes from the newest back**, and round again while that frees
  another. What it cannot undo stays on the list.
- **Undoing is one step**, so Ctrl+Z brings the change back, to review again.
- **Only a person keeps.** A person, or the agent that made it, may undo.
  `undo_my_session` now works from the record too: it leaves what I kept, and
  it still works after a restart within the same session.
- **The agent learns what I undid** through `diff_since`, and is told not to
  make that change again unless asked.
- **The record is not trusted.** A map may come from someone else, with a
  record made up to say one thing and do another. So it holds no operations to
  run. What an undo does is worked out from the kind of change shown, checked
  against the map, and can only be the reverse of that.
- **It does not grow for ever.** A kept change leaves the record. An undone
  one drops what was there before at once, and goes 30 days after. At most 200
  writes are remembered; past that the oldest go, looked at or not.

## Consequences

- **What an agent deleted stays in the map's folder until I keep or undo it**,
  and in the merge state's history after that, as any deleted topic does.
  The web page export leaves the record out.
- Changes made before this are not in the list, nor are those of a sync with
  GitHub or Linear, which I start myself.
- **A version from before 0.10.0 opens and saves such a map.** It neither
  shows the record nor loses it: it survives in the merge state. Tried with
  the version before this one. A direct write by an agent whose server is that
  old is not recorded.
- Tools 3.4.0: the result of a direct write names its record, and
  `diff_since` has one line more. Nothing changed in shape.

## Rejected

- **Storing the operations that reverse a change.** Simplest, and it would let
  a map carry edits that run when I press Undo on something else.
- **Keeping it in `proposals`, as accepted.** An older version stops at a key
  it does not know there and could not save the map.
- **A history of every version.** More than the question asks, and it answers
  "what did the map look like", not "take this one back and leave the rest".
- **Beside the map, in the profile.** It would not follow the map to another
  computer, and the merge would not know it.
