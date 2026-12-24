# ADR-0004 — Apache-2.0 engine, AGPL-3.0 app

**Status:** accepted · **Date:** 2026-10-20 · **One-way door #3**

## Context

The engine and the app want different licences, and the line between them has to
survive contact with the dependency graph. The positioning — "open, local-first, no
lock-in" — is what gets an unknown tool trialled at all, so the format must be
genuinely adoptable. At the same time, a competitor must not be able to host our
editor as a closed service.

## Decision

| Scope                                                                                | Licence    |
| ------------------------------------------------------------------------------------ | ---------- |
| `schema`, `core`, `layout`, `convert`, `persist`, `crdt`, `sdk`, `agent`, `apps/cli` | Apache-2.0 |
| `render`, `ui`, `apps/desktop`, `apps/web`                                           | AGPL-3.0   |

CLA required on all contributions, enforced as a required status check.

### Why `layout` and `persist` are Apache, not AGPL

Not obvious, and it came from treating the licence graph as a dependency graph.
draw.io export needs coordinates, so `convert` needs `layout`; an Apache package
cannot depend on an AGPL one. The same argument puts `persist` on the Apache
side, because the Apache CLI must read and write the container.

The consequence is better than the constraint required: **a third party can
read, lay out and render a `.mapora` identically to us using only
Apache-licensed code.** That is the interop surface that makes an open format
worth adopting.

## Consequences

**The trade, stated plainly:** a competitor may build a closed editor on the
Apache engine. They must write the renderer, the UI and the application
themselves — the expensive part — and still cannot host ours. We take that deal
in exchange for format adoption.

**Licensing choices preserved.** The CLA keeps the copyright in one place, so the
code can also be offered under other terms. Costs nothing now; impossible to add
later.

**Mechanically enforced.** Per-package dependency licence allowlists in CI. No
AGPL dependency may reach an Apache package.

Moving anything across the line needs a new ADR.

Rejected: **AGPL everything** (the format would be harder to adopt);
**Apache everything** (closed SaaS resale fully permitted); **FSL/BSL
source-available** (not OSI open source, which forfeits the positioning the
whole plan rests on).
