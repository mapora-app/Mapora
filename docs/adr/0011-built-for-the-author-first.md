# ADR-0011 — Built for the author first

**Status:** accepted · **Date:** 2026-10-20 · Re-scopes ADR-0004, ADR-0005

## Context

ADRs 0001–0010 were written as if for a product that whole teams use. That
framing produced a plan calibrated for a large team — 25 CI gates, three-OS
support, CLA infrastructure, SSO, org policy, approval workflows, a hosted
executor.

The actual goal is different. **The author wants this tool for their own daily
work.** Those are not the same project.

Two consequences follow immediately:

1. **The dominant risk changes.** The old R7 — solo capacity versus scope — was
   the most likely cause of death. If the author is the user, every month of
   use is a return. What _can_ kill it is a plan too large to finish.
2. **Validation is already done**, because the author is the user.

## Decision

Re-scope to what one person building for themselves needs. Specifically:

- **M4 collapses.** SSO, org admin, team dashboards, org-level agent policy,
  approval workflows and leader election are removed from the plan.
- **M3 becomes the goal**, not a checkpoint: the tool replaces MindManager for
  the author's daily work.
- **The gate list drops from 25 to nine** — those that protect the author's data
  and their future self. See [07](../07-engineering-constitution.md).
- **Windows first.** macOS and Linux when somebody asks. This narrows ADR-0005
  without reversing it: Tauri stays, and the WebKitGTK risk drops from high to
  deferred.
- **One-way doors go from five to four.** The product name stops being one: a
  personal tool can be renamed cheaply.
- **ADR-0004's licence split stands, its machinery defers.** The split costs
  nothing to keep. The CLA bot and trademark registration wait until outside
  contributions are taken.

## What is explicitly kept

The one-way doors, unchanged, because they are cheap now and expensive later —
and because the author will accumulate hundreds of their own maps:

- the file format, its schema, versioning and **two-way** migrations
- topic identity
- crash-safe persistence
- the CRDT behind a port — not for team collaboration, but because _author plus
  agent_ is genuinely two concurrent writers, and two of their own machines need to
  agree
- `core` purity, which is what keeps a solo project maintainable across years
- Unicode correctness from day one, since Serbian text breaks things in week one
- the agent interface and its injection hardening
- **ADRs**, the most undervalued practice in solo work: this project will be put
  down for months and picked up with no memory of why anything is as it is

## Consequences

Roughly 40% of the planned effort disappears, almost all of it machinery
for organisations. What remains is the part the author would build anyway.

**The trade accepted:** if hosted collaboration is ever wanted, that work has to be done then rather than having been
anticipated. This is deliberate — the architecture already supports it (the CRDT
is in from M1), so what is deferred is the _server and its administration_, not
the model that makes it possible.

**The deeper point.** Over-planning an unvalidated product is the same error as
over-building one, committed at the planning layer. This ADR is the correction,
and the plan it corrects was a textbook case of the uniform-care failure the
[constitution](../07-engineering-constitution.md) exists to prevent — which is
mildly embarrassing and worth leaving on the record rather than tidying away.
