# ADR-0012 — The agent API contract

**Status:** accepted, rule 8 amended by [ADR-0034](0034-a-server-waits-for-a-map-and-makes-one-when-asked.md) · **Date:** 2026-10-20 · **One-way door #4**

## Context

The agent interface is the reason to build this at all, and once my own
automation and scripts are written against it, its shape is a compatibility
obligation on me. [05 – Agent interface](../05-agent-interface.md) describes the
toolset; this ADR fixes the six rules that the toolset is not allowed to break,
so that later tools inherit them instead of re-deciding them.

Writing it now, before `apply()` exists, is a deliberate exception to rule 4 of
the [constitution](../07-engineering-constitution.md) — build vertical slices,
not layers against an imagined consumer. The exception is justified because this
is a one-way door and because each rule below prevents a bug class that is
extremely hard to detect after the fact, not because the API's full shape is
known yet. The _tools_ will be designed against real use; these _invariants_
will not change.

## Decision

Every write tool, on every surface (MCP, CLI, REST), obeys all six:

1. **Optimistic concurrency.** Every write carries `baseRev`. A stale write is
   rejected with the current rev and a diff — never silently merged. This is how
   a lost update is prevented when a human and an agent touch the same branch.

2. **Idempotency keys.** Every write carries a client-generated key. A retry
   after a timeout is a no-op, not a duplicate branch. Agents retry; without
   this, maps grow duplicate subtrees and nobody can say why.

3. **Atomic batches.** A batch applies entirely or not at all. No half-built
   structure after a validation failure on item 7 of 12.

4. **Agents never write geometry.** No coordinates, no sizes, no
   colour-as-meaning. Structure and semantics in; the layout engine places it.
   An agent therefore _cannot_ produce a messy map — the guarantee comes from the
   shape of the API, not from prompting.

5. **Provenance comes from the token.** Never from the payload. An agent cannot
   claim to be someone else, and `rule:<id>` provenance cannot be forged by a
   document.

6. **Reads are budgeted and truncation is explicit.** Every read has a token
   budget and, when it truncates, says so in-band with a continuation handle. A
   silently truncated outline makes an agent confidently wrong, which is worse
   than an error.

Two further rules carried over from the security design, restated here because
they are part of the contract rather than of any one tool:

7. **Content is returned as labelled, nonce-delimited untrusted data**, and no
   tool result ever carries an authority or permission field
   (see [05](../05-agent-interface.md)).

8. **Scope comes from the token and nowhere else** — map allowlist, operation
   allowlist, rate and size limits, expiry. Nothing in a document can grant,
   widen or imply a capability
   (see [ADR-0010](0010-imported-rules-are-quarantined.md)).

## Consequences

**Versioning.** The contract is versioned from the first tool. A breaking change
means a new major and a deprecation window, even with one user, because the one
user will have written scripts and forgotten the details.

**Rules 1 and 2 cost something real.** Every write needs a rev and a key, which
makes the simplest call more verbose than it would otherwise be. Accepted: lost
updates and duplicate subtrees are silent, and silent corruption is the failure
mode this whole plan is arranged against.

**Rule 4 constrains the UI too.** If an agent cannot write coordinates, then
layout must be good enough that it never needs to — which is the right pressure
to be under, and a reason the layout engine is Apache-licensed and part of the
interop surface ([ADR-0004](0004-license-split.md)).

**What is deliberately still open:** the tool names, their argument shapes, the
query language of `query()`, and the wire format. Those are two-way doors and
will be designed in M2 against the real agent loop.
