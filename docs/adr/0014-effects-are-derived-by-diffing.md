# ADR-0014 — Effects are derived by diffing, not emitted per operation

**Status:** accepted · **Date:** 2026-10-20 · Implements ADR-0003's duality invariant

## Context

ADR-0003 makes `document.json` authoritative for reading and the CRDT state
authoritative for merging, with a CI invariant that one projects to the other
byte-for-byte. Something has to carry a change from the operation model into the
CRDT.

The obvious design is for each operation handler to emit the CRDT primitives it
needs: `moveTopic` emits a move, `deleteSubtree` emits deletes plus relation
removals plus the `blockedBy` strips. That puts the meaning of "move a branch"
in two places — the handler and its effect emitter — and rule 5 of the
[constitution](../07-engineering-constitution.md) says stop when that happens.
It is also the kind of duplication that stays correct for about three months.

## Decision

Effects are **derived by diffing** the document before and against after:
`diffToEffects(before, after)`. One implementation, no per-operation emitter to
keep in step, and completeness is a property of the diff rather than of
remembering every case.

The effect vocabulary is deliberately mechanical — `createNode`, `moveNode`,
`deleteNode`, `setNodeData`, `setRelation`, `deleteRelation`. The adapter applies
them without knowing what any operation meant, so the semantics live in exactly
one place: core's `apply`.

Emission order is part of the contract:

1. relations gone or changed, so nothing dangles mid-sequence
2. deletes **deepest first**, so a parent never outlives its children
3. creates **shallowest first**, so a parent exists before its child
4. placement moves for every child of every touched parent, in final position
   order
5. node data for new and changed topics
6. relations new or changed

## Consequences

**Step 4 over-emits deliberately.** A parent whose children merely shifted gets a
move for each one. That makes placement idempotent rather than order-sensitive,
and a redundant move costs nothing. Correctness first; this is a two-way door.

**A pass over the document per apply.** Same order as the invariant check already
running there, so it changes nothing about the complexity class. If gate 9 ever
shows it mattering, the fix is an incremental diff, not a return to per-operation
emitters.

**Intent is lost, and that is fine.** The diff cannot tell a move from a delete
plus a create at the same position. It does not need to: the CRDT's job is to
hold state that merges, and the operation model has already decided what
happened. Where intent does matter — undo — it is carried by the inverse
operations, which _are_ emitted per operation because they encode meaning.

**The invariant is now enforced.** `project(crdt_state) === document.json` is
asserted byte-for-byte after every operation of a 300-run random sequence, plus
through a save-and-reopen round trip. Proven to bite against five deliberate
breaks: dropped placement effects, node data never updated, relations never
removed, deletes in the wrong order, and a projection dropping provenance.

**A simplification fell out.** The adapter used to derive its topic ids from
Loro's `TreeID` with a four-lane FNV expansion. Once the operation model owned
identity, that became both unnecessary and wrong — the two halves disagreed
about what a topic was called. Ids are now minted by the caller and stored in
the node's data, which removes a theoretical hash collision from the design.
