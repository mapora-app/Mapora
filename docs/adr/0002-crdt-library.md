# ADR-0002 — Use Loro as the CRDT, behind a port

**Status:** accepted — **confirmed by the M0 convergence fuzzer, 2026-10-20**
**Date:** 2026-10-20 · **One-way door #2**

> **Confirmation.** 1,000 random histories × 100 operations = **100,000
> operations** across 3 replicas with partitions, duplicate delivery and
> replays: **zero failures.** Convergence, single-root, acyclic-and-reachable,
> no-duplicates, sibling-order-unique and schema-valid all held. The Yjs
> fallback below is therefore not needed, and this ADR stands. The one thing the
> fuzzer did reject was using Loro's fractional index as the format's `order`
> field — see [ADR-0013](0013-order-keys-are-derived-not-crdt-metadata.md).

## Context

Moving a branch is a mind map's core operation, and concurrent tree moves are
the hardest problem in CRDTs. If Alice moves A under B while Bob moves B under
A, a naive merge produces a **cycle**: both branches become their own ancestors,
detached from the root, taking both users' work with them. That breaks model
invariant 2, and with agents restructuring maps at machine speed alongside a
human dragging topics, it is a routine case rather than an exotic one.

Yjs was the initial proposal, and it is the reasonable default — most mature,
richest ecosystem. It has no move-safe tree primitive.

A published third-party benchmark ran the reciprocal-move case directly:

| Library   | Reciprocal concurrent move | Native movable tree |
| --------- | -------------------------- | ------------------- |
| Loro      | converges, no cycle        | yes                 |
| Yrs (Yjs) | **cycle**                  | no                  |
| Automerge | **cycle**                  | no                  |

Loro implements Kleppmann et al.'s highly-available move algorithm with
fractional indexing for sibling order. Automerge treats a move as
delete-plus-reinsert, which behaves differently under concurrency. Yjs leaves
the tree to the application.

## Decision

Use **Loro**, accessed only through a port interface in `packages/crdt`.
`packages/core` never imports it.

Confirm with the M0 convergence fuzzer before any UI depends on it.

## Consequences

**Accepted costs.** Loro is past 1.0 with a stabilised core format and MIT
production packages (1.16.x), but has far less production mileage than Yjs, a
still-settling API, and a thinner ecosystem — its servers are described as
minimal, for testing and self-hosting. A production sync server
would be ours to write, so that gap costs us less than it would most projects.

**Licence hazard.** Loro's core is MIT; parts of its protocol repository's Rust
workspace are AGPL. The port boundary plus a per-package licence gate prevents
contamination of the Apache packages. Exact scope to be established in M0
(risk R5).

**WASM in the engine.** Loro is Rust compiled to WASM — precisely why `core`
must stay pure TypeScript and the adapter owns that boundary.

**Fallback, specified now:** Yjs with our own move-safe tree layer — topics as
`Y.Map` with `parentId` and fractional order, tree derived via a deterministic
cycle-breaking function. Converges, because every replica applies the same pure
function to identical LWW state. Honest cost: in the reciprocal case one move is
effectively discarded, where Loro preserves both meaningfully. Hence the
fallback, not the choice.
