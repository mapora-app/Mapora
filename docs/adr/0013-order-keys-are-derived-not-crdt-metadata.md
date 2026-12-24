# ADR-0013 — `order` in `document.json` is derived position, not CRDT metadata

**Status:** accepted · **Date:** 2026-10-20 · Refines ADR-0003, touches **one-way door #1**

## Context

Format v0 gives every topic an `order` key for sibling ordering, and
[02 – Document model](../02-document-model.md) invariant 5 requires those keys
to be unique within a parent. The obvious implementation was to lift Loro's own
fractional index straight into the field — it exists for exactly this purpose,
and it is already merge-safe.

The convergence fuzzer rejected that on its first real run:

```
[sibling-order-unique] replica 2: duplicate order keys under t_cp8e5s6e: [7f80, 7f80, 80]
```

With `enableFractionalIndex(0)` — jitter disabled, which the fuzzer needs for
reproducibility — Loro can mint the **same** fractional index for siblings
inserted concurrently on different replicas. The replicas still converge, and
the resulting sibling _order_ is still identical everywhere; what is not unique
is the index string. Invariant 5 is violated while nothing is actually wrong
with the CRDT.

Raising the jitter would avoid the collision, but it would make index minting
depend on randomness, which costs the fuzzer its reproducibility — and
reproducibility is what makes a failing seed shrinkable.

## Decision

**`order` is derived from converged sibling position at projection time**, not
read out of the CRDT:

```ts
order = position.toString(36).padStart(4, '0'); // '0000', '0001', ...
```

Base36 and zero-padded so lexicographic comparison equals numeric order.

The fractional index stays where it belongs: inside `crdt/state.loro`, as merge
metadata.

## Consequences

**It follows from ADR-0003 rather than contradicting it.** `document.json` is
authoritative for _reading_ and the CRDT state is authoritative for _merging_.
A fractional index is merge machinery; a reader only needs to know what order
the siblings are in. Putting it in the read model was a category error, and the
fuzzer caught it in minutes.

**Invariant 5 now holds by construction** rather than by hoping the CRDT
cooperates. Positions in a converged tree are distinct because they are
positions.

**Jitter stays at 0**, so the fuzzer keeps reproducible seeds — which is what
let this be shrunk to a three-element counterexample instead of a 400-line log.

**The cost:** `order` values are not stable across unrelated edits. Inserting a
sibling at the front renumbers the ones after it, so a single insertion touches
more lines of `document.json` than it strictly must. Accepted: the diff is still
correct, still readable, and still one-topic-per-line, and the alternative was a
field that violates its own invariant. If renumbering noise ever becomes
annoying in practice, the fix is sparse positions (step by 16) rather than
returning to CRDT internals.

**A reader implementing the format needs no CRDT.** They sort siblings by
`order` and are done, which is the interop property the whole Apache-licensed
engine exists to provide.
