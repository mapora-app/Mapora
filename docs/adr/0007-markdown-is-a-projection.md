# ADR-0007 — Markdown is a projection, not a format

**Status:** accepted · **Date:** 2026-10-20

## Context

A Markdown view of a map is valuable in two directions: an agent can read a map
in a few hundred tokens instead of parsing a whole file, and a person can read
it in any text editor or in Obsidian.

```markdown
# Q3 Launch {#t3q}

- Connector rollout {#t7k type=task due=2026-11-28 owner=@ana progress=40}
```

The temptation is to let agents write it back. That is the silent-data-loss
vector: the agent regenerates the file, drops the rich text, attachments,
styling and relation geometry it could not represent, and reports success. Three
weeks of work disappears with a green checkmark.

## Decision

Markdown is a **lossy projection** with a **declared lossless subset** — topic
tree, text, type, task fields, tags, markers, labelled relations, notes as
nested blockquotes. Documents entirely within the subset round-trip
byte-identically. Everything outside it is explicitly marked as elided:

```markdown
- Architecture diagram {#t8w type=reference}
  <!-- mapora:elided attachments=1 style=custom -->
```

Write rules:

1. Agents normally write through the **semantic toolset**, addressing topics by
   ID — not by replacing files.
2. A whole-file Markdown write is **rejected** unless the document is entirely
   within the lossless subset _and_ the request carries the matching `rev`.
3. Unknown attributes are **preserved into `ext`**, never dropped.
4. `{#...}`, `{` and `}` in topic text are escaped, and the escaping is
   fuzz-tested.

## Consequences

Agents cannot destroy a styled map by regenerating its Markdown, which is the
failure this ADR exists to prevent. The cost is that the convenient path — hand
an agent a file, take one back — is unavailable for rich documents, and the
semantic toolset has to be good enough that nobody wants it. That is the right
pressure to be under.

Fuzz targets from M2: projection round-trip on the lossless subset; arbitrary
unicode (RTL, CJK, emoji ZWJ, combining marks, bidi controls) surviving
projection and reparse; and adversarial topic text containing attribute syntax
or comment markers being unable to forge or alter another topic's attributes.

That last one matters because it is simultaneously a data-integrity test and an
injection test — the projection is an attack surface as well as a convenience.
