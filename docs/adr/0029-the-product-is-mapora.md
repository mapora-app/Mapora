# ADR-0029 — The product is Mapora

**Status:** accepted · **Date:** 2026-11-07 · **One-way doors #1 (the format) and #4 (the agent API), on purpose** ·
amended by [ADR-0040](0040-the-schema-is-named-by-where-it-is.md)

## Context

The product was called ChosenPath. As a name for a tool used by its author
alone that was fine; as a product name it said nothing about what it does,
read as a coaching or self-help phrase, and was probably crowded. ADR-0011
had already made the name a two-way door.

Candidates were checked against the US and EU trade-mark registers in the
software classes (Nice 9 and 42) and against the web. Real words in any
language were taken: Arbo (a live US class-42 ARBO), Klados (a fresh US
9 + 42 filing by an AI company), Ramo (a registered EU class-9 RAMO and an
opposed 9 + 42 application), Dendra (registered US 9 + 42), Trellis
(Microsoft's TRELLIS model), Odos (a crypto exchange tool). The coined ones
came back clean.

**Mapora** - _map_ + _-ora_, ma-PO-ra - was chosen: "map" is the same word
in most languages, three open syllables are said one way everywhere, and it
needs no wordplay. Found: no US marks; in the EU nothing in 9 or 42 (a live
word mark in 35 and 45); two small iOS apps of the same name, unregistered.

## Decision

**Everything is renamed, and nothing of the old name is kept** - the
author's choice, while there is no release and the author is the only user:

- The product, every package (`@chosenpath/*` -> `@mapora/*`), the command
  (`mapora`), the desktop app (`com.mapora.desktop`), the web app, the
  repository, the documents and the docs.
- **A map is a folder ending `.mapora`**, not `.cpath.d`. The `.d` only ever
  said "this is a folder"; Windows shows `Plan.mapora` as a folder like any
  other. A link to another map ends `.mapora` (or `.mmap`). If a single-file
  form ever comes, it is told apart by being a file.
- The format's identifiers follow: the core type is `MaporaDocument`, the
  schema's `$id` is under mapora.com (until ADR-0040), a mirror's mark in `ext` is
  `mapora.mirror`, and a mirror's topic ids are derived with the salt
  `mapora-mirror`.
- **The agent envelope is `<mapora:content>`**, and the toolset is 2.0.0:
  anything that looked for `<cpath:content>` breaks, which is what a major
  version says.
- The browser app's stored settings and recent maps start afresh (their
  storage is named `mapora`).

**No backward compatibility.** Nothing reads `.cpath.d`, `cpath:content`,
`chosenpath.mirror` or the old salt. The author's own two maps were migrated
once, by hand: renamed to `.mapora`, and the GitHub mirror map made again by
a sync, its topics now under the new ids.

## Consequences

- The format version is not raised for this: the document's shape is
  unchanged, and a pre-release clean break has no older reader to warn.
- Git history keeps the old name in its messages; it is not rewritten.
- **The earlier ADRs were edited for the name alone** - ChosenPath to
  Mapora, `.cpath.d` to `.mapora` and the like - an exception to their being
  immutable, so that a command or a path an ADR quotes is one that works.
  What each decided is untouched; this ADR is where the rename is recorded.
