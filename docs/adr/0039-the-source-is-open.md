# ADR-0039 — The source is open

**Status:** accepted · **Date:** 2026-12-24 · **One-way door #3 (licence)** ·
resolves Q6 · applies [ADR-0004](0004-license-split.md)

## Context

Whether to release Mapora at all was left open (Q6 in
[10](../10-risk-register.md)). The licence split had been decided on the first
day, but the licence texts were never added, so nobody could have used the code.

## Decision

**Mapora's source is published, under the split ADR-0004 chose.** Apache-2.0
for the format, the engine, the importers, the agent server and the command
line; AGPL-3.0 for the renderer and the apps. What lies outside a package is
Apache-2.0.

- **The public history starts here.** It is one commit. The history before it
  is kept, but not published.
- **The documents were edited once for this**, the accepted ADRs among them:
  personal details and private notes were taken out, and examples made neutral.
  It is the second exception to ADRs being immutable, after
  [ADR-0029](0029-the-product-is-mapora.md). No technical decision changed.
- **Outside code is not taken yet.** That needs a contributor licence agreement
  first ([06](../06-licensing.md)).
- **Security problems are reported privately**, through GitHub
  ([SECURITY](../../SECURITY.md)).

## Consequences

- It cannot be taken back. Copies stay out there, and what is released under a
  licence stays released under it.
- There is still no release to install: the Windows installer is unsigned (R13).
- The format can still change. Until a first release, a new version may ask for
  a migration.
