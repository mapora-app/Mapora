# ADR-0001 — Record architecture decisions

**Status:** accepted · **Date:** 2026-10-20

## Context

A solo, AI-assisted project generates code far faster than it generates
understanding. Six months on, the reason behind a boundary, a dependency or a
schema choice is unrecoverable — and the usual outcome is that someone
"simplifies" it back into the bug it was protecting against.

Chat history is not a record. It is long, unsearchable in practice, and the
reasoning is interleaved with abandoned alternatives, which makes it actively
misleading to re-read.

## Decision

Every decision that is expensive to reverse gets an ADR in `docs/adr/`,
numbered sequentially, immutable once accepted. Superseding an ADR means
writing a new one that references it, never editing the old one.

An ADR is **required** for:

- any of the five one-way doors ([constitution](../07-engineering-constitution.md))
- a change to package boundaries or the dependency rules
- a new runtime dependency
- a change to the licence of any package

CI requires an ADR reference in the PR when dependency manifests or boundary
configuration change.

## Consequences

Friction on adding dependencies, which is the point: unconsidered dependency
sprawl is how AI-assisted projects acquire licence problems and supply-chain
surface at the same time.

Format: Context, Decision, Consequences. Short. An ADR nobody reads because it
is long is as useless as no ADR.
