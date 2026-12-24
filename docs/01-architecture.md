# 01 — Architecture

## The principle

The dependency graph is designed **backwards from two constraints that cannot be
negotiated with**:

1. **The licence graph.** An Apache-2.0 package may never depend on an AGPL
   package. Get this wrong and the open format story collapses.
2. **Reuse across three hosts.** The same engine must run in the editor, the CLI
   importers and the test suite — and in a sync server if one is ever built.
   Anything it touches that only exists in a browser, or only in Node, breaks one
   of them.

Those two constraints, taken seriously, produce the whole layout. That is the
point — the boundaries are derived, not chosen by taste, which means they can be
enforced mechanically rather than defended in review.

## Package layout

```
packages/
  schema/        Apache-2.0   JSON Schema, format version constants, generated TS types.
                              Zero dependencies. The published spec artefact.
  core/          Apache-2.0   Document model, operations, undo, invariants, validation,
                              deterministic serialiser, Markdown projection.
                              ZERO I/O. No fs, no fetch, no DOM, no CRDT, no clock, no RNG.
  layout/        Apache-2.0   Layout engines (radial, tree, org, timeline). Pure.
  convert/       Apache-2.0   Importers + exporters: .mmap, .xmind, .mm, OPML, draw.io, Markdown.
                              Pure functions: bytes -> model, model -> bytes.
  persist/       Apache-2.0   Container read/write (directory form; zip deferred),
                              write-ahead journal, atomic commit, crash recovery.
                              BUILT - see gate 5.
  crdt/          Apache-2.0   The CRDT port (interface) + the Loro adapter.
                              Maps core operations <-> CRDT operations.
  sdk/           Apache-2.0   Typed client for the agent API. Shared by MCP server, CLI, REST.
  agent/         Apache-2.0   MCP server + semantic toolset over a local document.

  render/        AGPL-3.0     Canvas/WebGL renderer, hit testing, spatial index.
  ui/            AGPL-3.0     Editor shell, views, command registry, keymap, a11y.

apps/
  desktop/       AGPL-3.0     Tauri 2 shell (Windows first), file associations, auto-update.
  cli/           Apache-2.0   convert, validate, fidelity-score, projection tooling.
```

No `server/`, and no `apps/web`. Both were deferred indefinitely by
[ADR-0011](adr/0011-built-for-the-author-first.md). The boundaries are drawn as
though a server might exist, because that costs nothing now and is the
difference between adding one later and rewriting for it.

Dependencies may only point **down this list**. `core` sits near the top and
depends on `schema` alone.

## Why `layout` and `persist` are Apache, not AGPL

Non-obvious, and worth recording. Exporting to draw.io requires coordinates,
so `convert` needs `layout`. If `layout` were AGPL, an Apache package would
depend on an AGPL one — illegal. The same argument puts `persist` on the Apache
side, because the Apache CLI must read and write the container.

The happy consequence: **a third party can read, lay out and render a
`.mapora` file identically to us, using only Apache-licensed code.** That is
precisely the interop surface that makes an open format worth adopting, which
is the whole adoption lever. The licence constraint pushed us toward the better
design.

The trade, stated honestly: a competitor can take the engine and build a closed
editor on it. They would have to write the renderer, the UI and the whole
application — the expensive part — and they still could not host _our_ app,
because that is AGPL. We accept this in exchange for format adoption.
See [ADR-0004](adr/0004-license-split.md).

## Why the CRDT lives behind a port

`packages/crdt` exposes an interface; the Loro adapter implements it. `core`
never imports it. Three reasons, in order of importance:

1. **Licence isolation.** Loro's core is MIT, but parts of its sync-server
   workspace are AGPL. A port boundary keeps that contamination impossible — and
   CI can prove it.
2. **Replaceability.** Loro is young (see [ADR-0002](adr/0002-crdt-library.md)).
   If its tree semantics disappoint under the convergence fuzzer, we swap the
   adapter instead of the product.
3. **Testability.** `core` stays a pure function of its inputs, so document
   operations are tested without a CRDT, a clock or a filesystem anywhere near
   them.

## The rule that matters most

> **`packages/core` is pure.** No `fs`, no `fetch`, no `window`, no
> `Date.now()`, no `Math.random()`, no CRDT import.

Time, identity and randomness enter as explicit parameters. That single rule
buys deterministic tests, property-based testing, replayable operation logs, and
the ability to run the same engine in a browser, in Node, in a Tauri webview and
in a CI harness.

It is also the rule that AI-generated code violates first and most casually,
which is why it is machine-checked on every commit rather than trusted to
review. See [08 – Quality gates](08-quality-gates.md).

## Data flow

```
   .mmap / .xmind / .mm / OPML / drawio
                │
                ▼
          convert (pure)
                │
                ▼
   ┌────────  core model  ────────┐
   │   (typed topics, relations)  │
   └──┬────────────┬──────────┬───┘
      │            │          │
      ▼            ▼          ▼
   layout      serialiser   projection
      │            │          │
      ▼            ▼          ▼
   render    document.json  document.md
      │            │          │
      ▼            └──► persist ◄── crdt/state
     ui                  │
      │                  ▼
      ▼              .mapora file
   apps/desktop
```

Every arrow is one-directional and every box left of `persist` is a pure
function. Agents enter through `agent/` and `sdk/`, acting on the same core
operations the UI uses — never through a side door.

## Single mutation path

The model exposes **no setters**. Every change to a document — from the UI, an
importer, an agent, or an undo — is an **operation** applied through one
function:

```ts
apply(
  doc: MaporaDocument,
  operations: readonly Operation[],
  ctx: OpContext,
  options?: ApplyOptions,
): ApplyResult; // { document, inverse, adjustments } | { error }
```

**Built.** `apply` returns the **inverse operations** alongside the new
document, which is what makes undo exact rather than reconstructed, and it
validates every invariant on the result by default — a rejected operation is
cheaper than a document that serialises today and fails to open next month.

Field edits go through one `patchTopic` operation with an **allowlist** of
patchable keys. That is not tidiness: TypeScript does not survive the wire, and
a payload carrying `provenance` would otherwise be copied onto the topic, letting
an agent forge authorship. The allowlist is what makes
[ADR-0012](adr/0012-agent-api-contract.md) rule 5 true at runtime rather than
only in the types. `id`, `parent` and `order` are excluded for the same reason:
structure changes through `createTopic` and `moveTopic`, which maintain the
invariants.

`ctx` carries actor identity (human or which agent), timestamp and session, so
provenance and undo are structural rather than features someone remembers to
wire up. Suggest mode is the same pipeline with the result diverted into a
proposal instead of the document.

Consequence: undo, provenance, collaboration, agent writes, audit and
suggest mode are all _the same mechanism_. None of them can be retrofitted,
and none of them can be forgotten for a new feature, because there is no
other way to change a document.

## Crossing into the CRDT

`apply` decides what a change means. `diffToEffects(before, after)` turns the
resulting document change into **mechanical primitives** — `createNode`,
`moveNode`, `deleteNode`, `setNodeData`, `setRelation`, `deleteRelation` — and
the adapter applies them without knowing what any operation meant.

Effects are derived by **diffing** rather than emitted by each operation handler,
so the meaning of "move a branch" exists exactly once. See
[ADR-0014](adr/0014-effects-are-derived-by-diffing.md).

```
apply(doc, ops, ctx) ──► document.json          authoritative for READING
        │
        ▼
  diffToEffects ──► effects ──► adapter ──► crdt/state.loro    for MERGING
                                                  │
                              project() ──────────┘
                                  │
                        must equal document.json, byte for byte
```

That last line is gate 3's duality invariant, and it is what stops a saved
document and its CRDT state from describing different maps — which would make a
later merge silently resurrect or lose work.
