# ADR-0006 — The engine is pure TypeScript

**Status:** accepted · **Date:** 2026-10-20

## Context

The engine — model, operations, undo, validation, serialisation, import/export,
layout — must run in four places: the editor webview, the hosted server, the
CLI, and the test harness. A solo builder also needs velocity, and the engine is
where most of the work lives.

## Decision

`packages/core` and its siblings are **TypeScript**, and `core` is **pure**: no
`fs`, no `fetch`, no DOM, no CRDT import, no `Date.now()`, no `Math.random()`.
Time, identity and randomness arrive as explicit parameters.

## Consequences

**Good:** one language across editor, server, CLI and tests. The mature CRDT
options live in this ecosystem. Purity buys deterministic tests,
property-based testing, replayable operation logs, and the same engine running
unchanged in a browser, in Node and in CI.

**The cost:** layout and rendering at 10k+ nodes need deliberate optimisation
rather than language headroom. Managed by the performance budgets in
[08](../08-quality-gates.md) from day one, with the 16 ms edit-to-repaint
budget at 10k nodes set at the frame boundary specifically to force incremental
layout and a spatial index to exist early rather than arrive as an M3 rewrite.

**Escape hatch:** because `core` is pure and dependency-light, individual hot
paths can move to Rust/WASM later without restructuring anything. Note that the
CRDT adapter already owns a WASM boundary, so the toolchain will exist.

**Rejected: Rust core with a WASM binding.** Better performance ceiling and a
more serious open-source artefact, but materially slower to build solo, and the
FFI boundary is permanent friction on every model change — which, in the
milestones where the model is still moving, is most changes.

**Rejected: no core/UI separation.** Fastest first week, after which the server
and the CLI cannot share the engine. This is
the vibe-coding failure mode this plan exists to avoid, and the purity rule is
machine-checked precisely because it is the rule generated code violates first.
