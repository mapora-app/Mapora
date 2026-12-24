# ADR-0040 — The schema is named by where it is

**Status:** accepted · **Date:** 2026-12-24 · **One-way door #1 (the format)** ·
amends [ADR-0029](0029-the-product-is-mapora.md)

## Context

The format's schema was named by an address under mapora.com, a domain the
project does not own. Whoever registered it could have answered there with a
schema of their own.

## Decision

**The schema's `$id` is its address in this repository**, so it names a file
that is really there:

`https://raw.githubusercontent.com/mapora-app/Mapora/main/packages/schema/schemas/format-v0.json`

For its first hours it was under `nikolakv/Mapora`, where the repository was before
[ADR-0041](0041-the-web-app-opens-from-a-link.md) moved it. GitHub sends that
address on.

## Consequences

- No map changes and the format version stays: a map does not hold the address,
  and Mapora reads the schema from its own code, never from the network.
- Moving the repository or the file means a new name. After a first release that
  would break tools that look the schema up by it, so it needs an ADR.
