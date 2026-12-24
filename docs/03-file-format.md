# 03 — File format (`.mapora`)

**This is one-way door number one.** Once people have a thousand files, the
format is permanent. It gets a written spec, a published JSON Schema, a
conformance corpus and a version number before the first topic is ever
rendered.

## The tension to resolve

Four requirements that pull against each other:

| Requirement                         | Wants                                              |
| ----------------------------------- | -------------------------------------------------- |
| Open and adoptable by third parties | plain JSON, a schema, no exotic runtime            |
| Readable git diffs                  | deterministic text, one topic per block            |
| Clean human/agent merge             | CRDT state, which is binary and full of tombstones |
| Local-first, no server              | everything in the file                             |

A CRDT's state is not diffable. Canonical JSON cannot merge. Storing only one
of them loses a requirement we actually need.

## Resolution: a container holding both

`.mapora` is a container with two authoritative parts, each authoritative for a
different job.

```
map.mapora                  (zip, for sharing and email)
map.mapora/               (directory, for git — bit-identical content)
├── meta.json              format version, generator, content hash
├── document.json          CANONICAL. Authoritative for READING.
├── document.md            generated Markdown projection (regenerable)
├── crdt/*.loro            CRDT state, a file per save (ADR-0021). Authoritative for MERGING.
├── assets/                images, attachments, content-addressed (ADR-0020)
└── thumbnail.png
```

- **`document.json`** is deterministic, schema-valid, and the only thing a
  third-party tool needs to read a map. No CRDT implementation required. This
  is what makes the format genuinely open rather than nominally open.
- **`crdt/`** is what makes a human edit and an agent edit merge: each save
  writes its writer's state to a new file and removes only files it has taken
  in, so two writers saving at once never replace each other's
  ([ADR-0021](adr/0021-two-writers-and-the-first-agent-tools.md)).
- **`document.md`** is the agent-and-Obsidian-readable view, always
  regenerable, never authoritative.

Both forms of the container hold identical bytes, with a converter in each
direction, so a map can live in a git repository as a directory and be emailed
as a single file.

**Implemented in M1: the directory form only** (resolving open question Q2). The
zip form needs a dependency and is purely additive - a reader that handles the
directory form handles the zip form once unpacked - so it waits until there is a
reason to email a map.

The commit protocol that makes a save survive a crash lives in
`packages/persist/src/container.ts` and is covered by gate 5 in
[08](08-quality-gates.md): stage every file, write a journal, then rename. One
commit point, with roll-back before it and roll-forward after it.

### The invariant that holds it together

```
project(crdt/state.loro)  ==  document.json      (byte-for-byte)
```

CI enforces it over the whole corpus. A build where the CRDT state and the
canonical JSON disagree does not ship.

### When they disagree anyway: hand-edits are a feature

Someone will edit `document.json` in a text editor, or git will merge the text.
That is not corruption — it is the local-first promise working. So it has a
**defined** resolution rather than undefined behaviour:

1. On open, compare `document.json` against `project(crdt_state)`.
2. If they differ, compute the structural diff.
3. Replay that diff into the CRDT as operations authored by `local:file-edit`.
4. Surface it in the UI: "3 topics were changed outside Mapora."

Hand-editing therefore becomes a first-class input path with provenance, not a
way to corrupt a document. A text editor is just another collaborator.

## Determinism rules

Non-negotiable, because without them git diffs are noise and the CI invariant
above cannot exist:

- Keys in a fixed, documented order — never insertion order, never `JSON.stringify`
  default ordering.
- One topic per block, newline-delimited, so a changed topic is a changed line.
- `\n` line endings always; UTF-8, no BOM.
- Numbers in canonical form; no `-0`, no exponent notation, integers where
  integral.
- NFC Unicode normalisation on all text.
- Arrays ordered by a documented key, never by iteration order.
- No timestamps, hostnames, paths or usernames anywhere except explicit
  provenance fields.

Property test: `serialise(parse(bytes)) === bytes` for every file in the
corpus. Windows only for now — the cross-platform matrix goes back in if a
macOS or Linux build is ever wanted, and the rules above are written so that it
will pass when it does.

## Versioning and migration

`meta.json` carries `formatVersion`. Rules:

- Additive changes bump the minor version; older readers must tolerate unknown
  fields via `ext` (invariant 9).
- Breaking changes bump the major version and ship **both** an up-migration and
  a down-migration.
- **The down-migration is tested, not aspirational.** A user who upgrades, tries
  the new version and wants to go back must be able to. A format you cannot
  retreat from is a trap.
- Every golden corpus file is pinned at the version it was written at and
  migrated forward in CI on every commit.

A document keeps the version it was written at until it uses something newer:
defining its first counter or habit stamps it `0.2.0`, so its label never
claims less than it contains; a habit goal of `times` a `per`, or a day
ticked twice, stamps it `0.3.0`. A map that never uses fields stays `0.1.0`.
Undo takes the field back but not the stamp - a newer reader still reads the
older content, and a version that went backwards would misstate what had been
written.

| Version | Adds                                                                                                                                                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.1.0   | The first format.                                                                                                                                                                |
| 0.2.0   | `fields`: counters and habits, defined per map, valued per topic                                                                                                                 |
| 0.3.0   | A habit's goal - `times` a `per` day, week, month or year - and a day ticked more than once                                                                                      |
| 0.4.0   | A topic's `link`: another map by a relative path, or a web or mail address ([ADR-0019](adr/0019-links-between-maps.md))                                                          |
| 0.5.0   | A topic's `image` and `attachments`: files in `assets/`, named by their SHA-256 ([ADR-0020](adr/0020-images-and-attachments.md))                                                 |
| 0.6.0   | `proposals`: changes agents asked for, settled part by part by a person ([ADR-0026](adr/0026-suggest-mode.md))                                                                   |
| 0.7.0   | `views`: filters saved by name ([ADR-0028](adr/0028-roll-ups-filters-and-views.md))                                                                                              |
| 0.8.0   | Time fields: minutes logged by day, a goal of so long a period, a running timer; a filter on time ([ADR-0031](adr/0031-time-fields.md))                                          |
| 0.9.0   | A topic's `sources`: the project's files it was written from, and what they held when it was last checked ([ADR-0035](adr/0035-topics-name-the-files-they-were-written-from.md)) |
| 0.10.0  | `written`: what agents changed directly, with what was there before, to keep or undo ([ADR-0036](adr/0036-direct-changes-are-recorded-to-review-and-undo.md))                    |
| 0.11.0  | `link` in an agent's change: a topic linked to a map its person lets agents know of ([ADR-0038](adr/0038-agents-link-to-maps-the-person-lets-them-know-of.md))                   |

## Reserved surfaces in v0

Some features are known requirements but execute much later. Their **schema
shape is reserved in v0 anyway**, validated but unexecuted, because the schema
is the irreversible half and the engine is not.

| Reserved in v0                                                                                                           | Executes in          |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| `rules[]` — derived and effect rules ([ADR-0009](adr/0009-rules-derived-vs-effect.md))                                   | M2 / M3              |
| `rollup` policy per topic                                                                                                | M2                   |
| `legend.labels` — completion label vocabulary                                                                            | M2                   |
| `transclude` - a topic referencing another topic subtree ([ADR-0015](adr/0015-transclusion.md))                          | not built; validated |
| Derived-value namespace (never serialised; declared so no authored field collides)                                       | M2                   |
| `bindingRefs[]` — agent binding _references_, never credentials ([ADR-0010](adr/0010-imported-rules-are-quarantined.md)) | M3                   |

Derived values are **never written to `document.json`**. They are recomputed on
read. Persisting them would break the determinism invariant the moment a rule
changed, and would resurrect exactly the staleness problem that the derived/effect
split exists to remove.

Note that rules travelling inside documents is what makes
[ADR-0010](adr/0010-imported-rules-are-quarantined.md) a format-level security
concern rather than an application one: an opened file carries automation, so
quarantine has to be part of what reading a file means.

## The Markdown projection

```markdown
# Q3 Launch {#t3q}

- Connector rollout {#t7k type=task start=2026-11-03 due=2026-11-28 owner=@ana progress=40}
  - Security review {#t2m type=task blocked-by=t9x tags=[legal]}
- Should we support SSO at launch? {#t4p type=question}
```

A few hundred tokens for a map an agent would otherwise need the whole file to
understand, and readable in any text editor.

### It is a projection, not a format

**The projection is lossy, and saying so precisely is what prevents silent data
loss.** It cannot represent rich-text runs, images, attachments, relation
geometry, styling, comments or full provenance.

So the spec declares a **lossless subset**: topic tree, text, type, task
fields, tags, markers, labelled relations, notes as nested blockquotes.
A document entirely within the subset round-trips byte-identically. Everything
else is marked in the projection as elided:

```markdown
- Architecture diagram {#t8w type=reference}
  <!-- mapora:elided attachments=1 style=custom -->
```

### Agents write patches, not files

Whole-file Markdown writes are the data-loss vector: an agent regenerates the
file, silently drops what it couldn't represent, and three weeks of styling and
attachments are gone with a green checkmark.

Therefore:

- Agent writes go through the **semantic toolset** (`add_topics`, `move`,
  `set_task_fields`), addressing topics by ID. This is the normal path.
- A whole-file Markdown write is **rejected** unless the document is entirely
  within the lossless subset _and_ the request carries the matching `rev`.
- Unknown attributes in submitted Markdown are **preserved into `ext`**, never
  discarded.
- `{#...}`, `{`, `}` in topic text are escaped, with the escaping fuzz-tested.

### Fuzz targets

Running from M2, continuously:

- `parse_md(project_md(doc)) == doc` for every doc in the lossless subset.
- Arbitrary unicode in topic text survives projection and reparse: RTL, CJK,
  emoji with ZWJ sequences, combining marks, bidi control characters.
- Adversarial text containing attribute syntax, comment markers and newlines
  cannot inject or alter a different topic's attributes.

## Why a new format rather than extending `.mm` or `.xmind`

Considered and rejected. Neither carries typed topics, a marker legend,
labelled relations, provenance or CRDT state, and both would need extensions
large enough that compatibility becomes a claim rather than a fact. We ship
high-fidelity **converters** for both instead, which is the honest version of
interoperability. See [ADR-0003](adr/0003-canonical-format-and-crdt-duality.md).
