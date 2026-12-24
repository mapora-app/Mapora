# ADR-0016 — Import `.mmap`, do not export it

**Status:** accepted · **Date:** 2026-10-20 · Resolves open question Q3

## Context

Q3 asked whether `.mmap` support should be read-only or round-trip. The
argument for export is real: writing a competitor's format back is the
strongest possible proof of "no lock-in", and it is an escape hatch if this
project is ever abandoned.

Reading and writing that format are not comparable jobs, though. Reading is
forgiving — an attribute we do not understand goes into `ext` and the import
still succeeds. Writing is not: MindManager either opens the file or it does
not, and the contract is 179 KB of XSD plus whatever the application assumes
beyond it. A half-correct exporter is **worse than none**, because it looks
like it worked.

## Decision

**Import only.** No `.mmap` writer.

The escape hatch is served better elsewhere, and already is:

- `document.json` is plain JSON with a published schema — readable by anything,
  with no Mapora code at all ([ADR-0003](0003-canonical-format-and-crdt-duality.md))
- the Markdown projection is readable in any text editor
- draw.io and OPML export reach other tools without pretending to be one

Revisit only if a migration customer specifically needs to hand a map back to
MindManager. That is a real scenario, and it is also the scenario where someone
is paying enough to justify the work.

### Two dependencies, both permissive

`packages/convert` is Apache-2.0, so both must be too (gate 1 enforces it).

| Dependency                | Licence | Why                                                                                                                                                                                                                         |
| ------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fflate` 0.8.3            | MIT     | zip and DEFLATE. Pure JS and tiny, so the importer runs in Node, in a test and in a browser — a user should be able to drop a `.mmap` onto the app. `node:zlib` would have worked and would have tied the importer to Node. |
| `@rgrove/parse-xml` 5.0.0 | ISC     | XML. Chosen for what it refuses to do: no DTD processing and no external entity expansion.                                                                                                                                  |

That second point is the whole reason not to hand-roll or to grab the most
popular parser. [docs/08](../08-quality-gates.md) says importers parse hostile
input **by definition** — a `.mmap` arrives by email — and the classic XML
attacks are entity expansion and billion laughs. A parser that cannot expand an
entity cannot be made to.

## Consequences

**The format is read-only in one direction, and that is stated plainly** rather
than left as an unimplemented promise. The fidelity report says what was not
imported; nothing claims a round trip that does not exist.

**Import preserves identity.** A topic's `OId` is base64 of 16 bytes — the same
128 bits as our canonical id ([ADR-0008](0008-topic-identity.md)) — so
`topicIdFromBytes(base64Decode(OId))` maps it exactly. Re-importing an updated
`.mmap` therefore recognises topics it has seen before, which makes repeated
import a **sync** rather than a duplicate-everything conversion. That is worth
more than export would have been.

**Rules are quarantined, not dropped.** A real personal map uses six SmartRules
([corpus/MMAP-STRUCTURE.md](../corpus/MMAP-STRUCTURE.md)), so
[ADR-0010](0010-imported-rules-are-quarantined.md) applies on day one: they
arrive present, visible and inert, and the fidelity report counts them.
