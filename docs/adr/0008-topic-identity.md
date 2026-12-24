# ADR-0008 — Opaque canonical IDs with derived short aliases

**Status:** accepted · **Date:** 2026-10-20 · **One-way door #1**

## Context

Stable identity per topic is what lets a human edit and an agent edit merge
cleanly — each change points at a topic, not a line number. The requirements
hold simultaneously:

- unique with **no coordination**, since offline replicas create topics freely
- **never reused**, so a deleted topic's ID cannot come back
- stable across import, export, save and merge
- short enough to read in a Markdown projection and say to an agent

The original sketch used sequential aliases — `{#t1}`, `{#t2}` — which read
beautifully.

## Decision

Two levels.

**Canonical ID:** opaque, 128 bits, base32, minted locally, never parsed for
meaning. This is what the format, the CRDT and the agent API use.

**Short alias:** a deterministic _derivation_ from the canonical ID — `t` plus
the shortest unambiguous base32 prefix within the document, minimum three
characters, lengthened on collision. Exactly git's short-hash model.

```
canonical  t_k7f3qm2xw9bd4npr8sv6ty
alias      t3q     ->  t3qm if another topic collides
```

## Consequences

**Why not sequential.** Two replicas editing offline would both mint `t7` for
different topics, and the merge would be ambiguous precisely when merging
matters most. Any fix needs a coordinator, which contradicts local-first. This
is the one place the original sketch had to change.

**What is kept.** Derived aliases are still short, stable, typable and
human-readable, and they converge without coordination because every replica
computes them from identical state with the same pure function.

**Display-only numbering survives.** The UI may show outline numbering (1, 1.1,
1.2) because that is a view concern. It never reaches the file, the API or the
projection.

**Aliases can lengthen.** Adding a topic may extend an existing alias from `t3q`
to `t3qm`. Aliases are therefore display and convenience identifiers; anything
persisted or sent over the API uses the canonical ID. The agent API accepts
either and always returns canonical.
