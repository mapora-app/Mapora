# 04 — Collaboration & CRDT

**One-way door number two.** The CRDT's semantics leak into the file format, the
agent API and the undo model. Changing it later is a migration of every
document in existence.

## Moving a branch is the core operation

In a mind map, "move this branch under that one" is not an edge case — it is
what the tool is _for_. Restructuring is the activity. And concurrent tree
moves are the single hardest thing in CRDT-land:

> Alice moves branch **A** under **B**. Concurrently, Bob moves **B** under
> **A**. Both operations are individually valid. Applied naively, the result is
> a **cycle** — A and B become their own ancestors, detached from the root. The
> document is now unopenable, and both users' work is inside the orphaned ring.

This violates model invariant 2, and it is not hypothetical: it happens whenever
two people tidy the same map, and it will happen constantly once agents
restructure maps at machine speed while a human is dragging topics.

## Finding: Yjs cannot do this safely

The note proposed Yjs, which is the reasonable default — it is the most mature
CRDT library, with the richest ecosystem. But it has no move-safe tree
primitive, and this is a known, measured result rather than a theoretical worry.

A published head-to-head benchmark ran exactly the reciprocal-move case
(A into B, B into A, concurrently):

| Library               | Concurrent reciprocal move | Native movable tree |
| --------------------- | -------------------------- | ------------------- |
| **Loro**              | converges, **no cycle**    | yes                 |
| Yrs (Yjs's Rust port) | **produces a cycle**       | no                  |
| Automerge             | **produces a cycle**       | no                  |

Automerge handles moves as delete-plus-reinsert, which behaves differently under
concurrency (and duplicates content in the reciprocal case). Loro implements
Kleppmann et al.'s highly-available move algorithm, with fractional indexing for
sibling order, giving real `moveBefore`/`moveAfter` operations.

**Recommendation: Loro, not Yjs.** This is the one place the plan departs from
the note, and the reason is the product's central operation.

## The honest costs of Loro

Recording these so the decision can be revisited on evidence rather than vibes:

- **Younger.** Past 1.0 with a stabilised core data format and MIT-licensed
  production JS/WASM and Rust packages (1.16.x at time of writing) — but with far
  less production mileage than Yjs, and an API still settling.
- **Thinner ecosystem.** Yjs has mature editor bindings, awareness and
  battle-tested servers. Loro ships `loro-websocket` (MIT) plus minimal servers
  described as being for local testing or self-hosting. **This costs nothing
  here**, because no sync server is planned — the ecosystem gap is entirely in
  the part that was deferred.
- **Licence hazard.** Loro's core packages are MIT, but parts of its protocol
  repo's Rust workspace are AGPL, and the Apache-licensed engine must not link
  those. Mitigated structurally: the CRDT sits behind a port, and a CI licence
  gate fails the build on an AGPL dependency reaching an Apache package. See
  [risk register](10-risk-register.md), R12.
- **WASM in the engine.** Loro is Rust compiled to WASM. This is exactly why
  `core` must not import it: `core` stays pure TypeScript, and `crdt` is the
  adapter that owns the WASM boundary.

## The fallback, specified now rather than improvised later

If the M0 convergence fuzzer finds Loro's tree semantics wanting, the fallback
is **Yjs plus a move-safe tree layer we own**:

- Each topic is a `Y.Map` holding `parentId` and a fractional `order`. The tree
  is never a Yjs structure; it is derived.
- `parentId` converges by Yjs's last-writer-wins, so **every replica sees an
  identical parent map**.
- The tree is materialised by a **deterministic, pure cycle-breaking function**
  over that map: detect cycles, and break each by demoting the member with the
  lowest `(topicId)` ordering to its nearest non-cyclic ancestor.

Because every replica applies the same pure function to identical state, all
replicas converge on the same tree. The cost is honest and must be stated:
**intent is not always preserved** — in the reciprocal case one of the two moves
is effectively discarded, where Loro preserves both meaningfully. That is a
worse product, which is why it is the fallback. See
[ADR-0002](adr/0002-crdt-library.md).

## The M0 convergence fuzzer — result

**Built, run, and Loro passed.** 1,000 random histories × 100 operations =
**100,000 operations** across 3 replicas with partitions, duplicate delivery and
replayed payloads. Zero failures, in 365s. The nightly target of 10⁶ operations
is about an hour at this throughput.

| Property                                     | Result                   |
| -------------------------------------------- | ------------------------ |
| Convergence — byte-identical `document.json` | pass                     |
| Exactly one root                             | pass                     |
| Acyclic and fully reachable from the root    | pass                     |
| No duplication                               | pass                     |
| No lost topics                               | pass                     |
| Sibling order keys unique within a parent    | pass, **after ADR-0013** |
| Projection validates against format v0       | pass                     |

So the Yjs fallback below is not needed, and [ADR-0002](adr/0002-crdt-library.md)
stands on measurement rather than on a third-party benchmark.

### What it found

Three defects, **none of them in Loro**:

1. **Using Loro's fractional index as the format's `order` field was wrong.**
   With jitter 0, concurrently-inserted siblings can be minted the same index
   (`[7f80, 7f80, 80]`), violating model invariant 5 while the CRDT itself was
   perfectly correct. `order` is now derived from converged position —
   [ADR-0013](adr/0013-order-keys-are-derived-not-crdt-metadata.md).

2. **The harness's "no lost topics" check cried wolf twice.** A topic _created_
   under a concurrently-deleted parent is born into a deleted subtree and
   legitimately disappears; the deleting replica could not have captured it,
   because it had never seen it. Then the same thing one level deeper: a topic
   _moved_ into a doomed subtree, whose creation chain never touches a delete.
   The exemption now closes over **every parent a topic was ever placed under**.

   That deliberately under-reports — a topic that passed through a doomed parent
   and was moved somewhere safe is exempted even though losing it would be a real
   bug. Under-reporting is the right direction: a fuzzer that cries wolf gets
   muted, and then it protects nothing.

3. **Loro's tree is a forest; format v0 has exactly one root.** Making
   root-level placement unrepresentable in the port — `createChild` and `move`
   both require a parent — was cheaper than detecting a second root afterwards.

### How it works

This was written **before** the library was committed to, and it was the gate on
that decision:

1. Generate random operation sequences across N simulated replicas:
   create, delete, move, reparent, reorder, text edit, field set.
2. Deliver operations in random orders, with partitions, duplicates and
   replays.
3. After quiescence, assert:
   - **Convergence** — all replicas' `document.json` are byte-identical.
   - **Invariants hold** — single root, acyclic, all references resolve.
   - **No lost topics** — every created-and-not-deleted topic is reachable
     from the root. _Orphaning is data loss even when the structure is valid._
   - **No duplication** — no topic appears twice.
4. Shrink any failing case to a minimal reproduction and commit it as a
   regression test.

Assertion 3 is the one that catches real bugs, and it is the one a
library's own test suite will not have run for your schema.

## The vocabulary merges one entry at a time

Tags and marker definitions live in CRDT maps of their own, one entry per id.
They used to ride in the document's metadata as whole values: two people
defining different tags at once would each write the whole set, and the last
write would drop the other's. Now each keeps theirs, as concurrent topics do.

A snapshot saved before the split still carries the vocabulary in its
metadata. Joining it moves the entries across once - otherwise the first tag
defined afterwards would land in the new map and hide every old one.

## Counts add up; ticked days are a set

A counter's value is not stored as a value. Two devices offline, each adding
1 to a count of 3, would each write 4, and the merge would keep one: 4, not 5.
So a count lives in a Loro **counter**, and the adapter writes each new value
as the change from what that replica holds - "the count is 5" becomes "+2" on
a counter at 3. Concurrent increments then add: measured, 3 + 1 on one
replica and + 2 on the other converge on 6 on both.

A habit's days live in a map keyed by day, so a day ticked on each of two
devices is both days, and an untick removes only that day.

Both are **root** containers, named for the topic and the field. A container
made inside a node's data on two replicas at once is two containers, and the
merge keeps one of them - one device's counting lost whole. A root container
is found by its name, so both replicas reach the same one. Which fields a
topic carries is ordinary node data, last writer wins, like its tags. A field
taken off is not emptied: put back, its value is written as a change like any
other. Restoring a deleted topic therefore writes no change at all to its
counter - its count comes back once, not twice.

## Undo in a collaborative document

Undo is **not** "reverse the last operation." In a shared document that would
revert someone else's work.

- Undo is scoped to an **actor and session**: it reverts operations whose
  provenance matches, as new forward operations (never by rewinding shared
  history).
- An agent session is a scope, which is what makes "roll back everything that
  agent just did" one action.
- Undo of a move whose target has since been deleted is defined, not undefined:
  the topic lands at its nearest surviving ancestor and the user is told.

**Built**, with one semantic worth stating precisely: **provenance is not
restored by an undo.** The identity property is `undo(apply(doc, ops)) == doc`
_ignoring provenance_, because the undo really did happen, at a real time, by a
real actor, and the document should say so. Restoring provenance would be
rewinding shared history, which the rule above forbids.

"Never touches another actor's changes" is enforced concretely: an inverse field
patch is **skipped** when the topic's `changedBy` is no longer the undoing actor,
and the skip is reported rather than silently dropped. Structural operations are
allowed through, because they already rebase.

**Redo, and undo that walks back.** Because an undo is recorded as an entry of
its own, every entry says what it is - an edit, an undo, or a redo - and which
entry it reversed. Undo walks back through the actor's edits and redos, never
through undos; redo re-applies the actor's newest undo, until that actor makes
a new edit, which leaves the undone future unreachable as in every editor. An
earlier version recorded undos without a kind, and `undoLast` took the newest
outstanding entry - which after one undo was the undo itself, so a second
Ctrl+Z undid the first: edits A, B, C undid as C, B, C, B, never reaching A.
The property test had applied the inverses directly rather than through
`undoLast`, proving the inverses right and never running the function the app
calls. It now drives `undoLast` and `redoLast` themselves, with loops bounded
so a regression fails rather than hangs.

The property test found nothing on its first run — which, per rule 7 of the
[constitution](07-engineering-constitution.md), was the warning sign. Two
deliberate breaks survived it: a move inverse that forgot its original index,
and a delete inverse that forgot the `blockedBy` references it stripped. The
generator had never produced a mid-position move in a multi-child parent, and
never set `blockedBy` at all. Both now have deterministic tests, and the
generator sets cross-references.

## Suggest mode

A proposal is the same operation pipeline with the output diverted:

```
agent ops ──► validate ──► apply to shadow doc ──► Proposal { ops, diff, provenance }
                                                        │
                                   human accept/reject per branch
                                                        │
                                                        ▼
                                              apply to live doc
```

Because proposals are stored as operations rather than as a patched copy, they
rebase onto a document that has moved on, and acceptance is per-branch.

**Built** ([ADR-0026](adr/0026-suggest-mode.md)), with one refinement: a
proposal stores what the agent _asked_ - add this branch, set that due date -
rather than the operations its call would have made, and core plans each part
into operations when a person accepts it, against the map as it is then.
Operations planned at proposal time carry what the map was: a task change
holds the whole task, and accepting it later would put back a start date the
person had moved. Replanning is the rebase. A proposal is part of the map, so
accepting is one edit - one undo step, merged like any other - and in the CRDT
each proposal is one entry, set whole, like a tag definition.

## What is deferred

[ADR-0011](adr/0011-built-for-the-author-first.md) keeps the CRDT and drops
everything around it: no sync server, no leader election, no awareness protocol,
no multi-human collaboration work.

The CRDT stays because **me plus an agent is genuinely two concurrent writers**,
and because my laptop and desktop need to agree — syncing `.mapora` files through
any ordinary file-sync tool only works if concurrent edits merge properly. That
is the whole justification at this scale, and it is sufficient.

## Presence

Loro's JS stack supports ephemeral data (cursors, selections) over the same
connection as document updates; the Rust crate does not, which is fine since
presence is a client concern. An agent gets presence like any collaborator — a
name, a colour, and a cursor on the topic it is currently writing — so a human
can see an agent working rather than discovering its edits afterwards.
