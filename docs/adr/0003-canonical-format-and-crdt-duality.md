# ADR-0003 — `.mapora` holds canonical JSON and CRDT state side by side

**Status:** accepted · **Date:** 2026-10-20 · **One-way door #1**

## Context

Four requirements that pull against each other:

| Requirement                      | Wants                                      |
| -------------------------------- | ------------------------------------------ |
| Open, adoptable by third parties | plain JSON with a schema                   |
| Readable git diffs               | deterministic text                         |
| Clean human/agent merge          | CRDT state, which is binary and tombstoned |
| Local-first, no server           | everything in the file                     |

CRDT state is not diffable. Canonical JSON cannot merge. Storing only one loses
a requirement we need. Three-way text merging JSON trees is not an option —
tree merges are exactly what CRDTs exist for.

## Decision

A container holding both, each authoritative for a different job:

- **`document.json`** — deterministic, schema-valid. Authoritative for
  **reading**. A third-party tool needs nothing else; no CRDT implementation
  required. This is what makes the format genuinely open rather than nominally.
- **`crdt/state.loro`** — authoritative for **merging**.
- **`document.md`** — regenerable projection, never authoritative.

CI invariant across the whole corpus:
`project(crdt/state.loro) === document.json`, byte-for-byte.

Two container forms with identical content: `.mapora` zip for sharing, `.mapora/`
directory for git.

### Divergence is a defined input, not corruption

Someone will hand-edit `document.json`, or git will merge it. On open, if it
differs from `project(crdt_state)`, we compute the structural diff and replay it
into the CRDT as operations authored by `local:file-edit`, then tell the user.

A text editor therefore becomes just another collaborator, with provenance —
which is the local-first promise actually working rather than being claimed.

## Consequences

Larger files, and two representations to keep in step — paid for by the CI
invariant, which converts a whole class of silent corruption into a build
failure.

Rejected alternatives: **CRDT-only** (not open, not diffable, unreadable without
our code); **JSON-only** (no merge, so collaboration becomes a
rewrite); **extending `.mm` or `.xmind`** (neither carries typed topics, a
legend, labelled relations, provenance or CRDT state — compatibility would
become a claim rather than a fact, so we ship high-fidelity converters instead).
