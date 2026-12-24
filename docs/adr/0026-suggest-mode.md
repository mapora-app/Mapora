# ADR-0026 — Suggest mode: an agent's changes as proposals a person accepts

**Status:** accepted · **Date:** 2026-11-03 · **One-way doors #1 (the format) and #4 (the agent API)**

## Context

M2 asks for suggest mode: "proposals rebase onto a changed document, accept
per branch". docs/05 names it as the middle permission level, `suggest` -
write tools, diverted into proposals for human review - and docs/04 sketches
it as the operation pipeline with its output diverted. Until now an agent
could only read, or write straight into the map.

Three questions decided the shape:

- **Where a proposal lives.** Beside the map, as files of its own, or in it.
  Beside, accepting one would be an edit in the map and a change to a file
  outside it, and Ctrl+Z could undo only the first. In the map, accepting is
  one edit like any other: one undo step, saved and merged by what already
  saves and merges both writers (ADR-0021).
- **What a proposal holds.** The edits the agent's call would have made, or
  what it asked for. Edits are planned against the map as it was: a task
  change carries the whole task object, so accepting it later would put back
  a start date the person had moved since. What was asked - "set the due
  date" - can be planned again against the map as it is when accepted. That
  replanning is the rebase.
- **Who settles one.** A person, and only a person. A rule triggered by
  content is capped at suggest (ADR-0010) precisely so that the worst case is
  a proposal a human rejects; that holds only if nothing else can accept.

## Decision

**A proposal is part of the map** (format 0.6.0): `proposals`, by id
(`p_` and 26 base32 characters), each `{ by, at, session?, parts }`. A part
is one `change` and, once settled, its `outcome` - accepted, rejected or
withdrawn - with who settled it and when. `by`, `at` and `session` are
stamped from the writer's identity by core, never taken from what it sent,
like a topic's provenance.

**A change is what was asked, not the edits** (`ProposedChange`): `add` a
branch under a topic (with ids minted when proposed), `update` a topic's
name, type, note or four task fields (`null` clears one), `move`, `delete`,
or `link` with a label. Core's `planChange(doc, change)` turns one into
operations against a document - when it is accepted, against the map as it
is then. Field by field: what the person changed since stays unless the part
itself changes it; a branch goes under its parent wherever the parent now
is; a part whose topic is gone says so and cannot be accepted.

**An agent's direct writes go through the same planner.** The tools read
their arguments into changes; a writing agent's are planned and made, a
suggesting agent's are held - so a write and an accepted proposal of it are
the same edits, by construction.

**Per branch.** A part is a unit a person accepts alone: each top-level
topic of an `add_topics` with everything under it, each topic of a
`delete_topics`, each update, move or link.

**Three operations** in core: `propose` (stamps, checks every change, and
drops the same agent's proposals settled more than 30 days before - kept that
long so it can see how they went); `settle` (parts accepted, rejected or
withdrawn - accepted ones planned and made, in order, within the same
`apply`); and `setProposal`, which puts one back exactly - what undoing the
other two does. In the CRDT a proposal is one entry in a map of its own, set
whole, like a tag definition; an agent proposing while a person settles
another proposal keeps both.

**The rules, in core, not only in the UI:**

- `accepted` and `rejected` only by a person (`user:` or `local:`), never by
  the agent that proposed it, nor any agent or rule. `withdrawn` only by the
  agent that proposed it.
- A change is checked whenever it is planned, not only when proposed: a
  proposal is read from a file anyone may have edited. It can only ever do
  what a suggesting agent could ask for - names, types, notes, four task
  fields, structure, labelled links of at most 64 characters - never a
  style, a link out of the map, a picture, an owner, provenance or a rule.
- A topic an accepted part makes is created by the agent and changed by the
  person (`OpContext.author`): it says who wrote it and who let it in. An
  accepted update is the person's change.

**The agent side** (tools 1.1.0, `mapora mcp ... --suggest`):

- The write tools are offered, and say they are held as proposals. Every
  contract rule still applies: `baseRev` (a proposal is refused as stale like
  a write), keys, one call one batch, no geometry, provenance from the token,
  rate limits. A call is one proposal; the result names it, its parts, and
  the ids its topics will have.
- It writes against its draft - the map with its own waiting parts in - so it
  can add under a topic it proposed a moment ago. It reads the map as it is;
  `get_outline` says how many of its parts wait, `get_topic` reads a proposed
  topic marked as such, and `get_proposals` lists its proposals and how each
  part went.
- `diff_since` reports its parts settled since, with the outcome and who.
- `undo_my_session` withdraws its parts from this run still waiting; what a
  person accepted stays theirs.
- No tool settles anything.

**The app side:** a Suggestions pane beside the map (Alt+S, a toolbar button
shown with a count while anything waits, a notice when parts arrive), each
part in words with Accept and Reject, and Accept all / Reject all for a
proposal. A topic a part would add is drawn where it would go, pale and
dashed, under an id no real topic has, so the map treats it like a linked
map's topic: there to look at, never to edit. Right-click on it, or on a
topic a part would change, offers Accept and Reject. A part that needs
another - added under a proposed topic, linked to one - accepts what it needs
first; rejecting a part rejects what needs it. The parts are tried in order
against a draft, so one that cannot be made says why before Accept is
pressed. Each accept or reject is one `view.run`: one undo step.

## Consequences

- **Format 0.6.0**, additive: `proposals` beside the vocabulary. The
  serialiser writes one proposal a line. The interactive web page leaves
  proposals out; Word, Excel and the outline read only topics.
- `planChange` is now how every agent write is made. The agent tests from
  before pass unchanged, and a link label longer than the format's 64
  characters, which used to be written, is refused.
- **Two devices settling different parts of one proposal at once** keep one
  device's settlement: the CRDT sets a proposal whole. The other device's
  accepted edits still land; that part then shows as waiting and cannot be
  made ("already in the map"), so it is rejected by hand. Acceptable for one
  person; parts as entries of their own would fix it.
- A proposed link is listed, not drawn.
- **Checked:** in tests - core (rebase, per part, who may settle, forged
  proposals, undo, pruning, the schema), the CRDT (duality, two writers), the
  agent (the M2 loop through the folder: proposed, settled by a person,
  reported back; stale; withdrawn; session scope) and the app's logic
  (needs, cascades, problems). Thirteen deliberate breaks of these
  properties, each caught. In the browser on the author's real map: a
  suggesting agent writing to the same folder from another tab while the app
  had it open - the parts arriving within seconds with a notice, the
  proposed branch drawn dashed with a part from a later call under it, Accept
  taking the part it needed along, Undo and Redo, Reject, the right-click
  menu, a save, and the agent reading back exactly what was accepted and
  rejected and by whom.
- **Not built:** comments; a reason the agent gives for a proposal; editing a
  part before accepting it; tags and markers through the tools.
