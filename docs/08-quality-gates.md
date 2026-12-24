# 08 — Quality gates

The nine gates from the [constitution](07-engineering-constitution.md), made
concrete. Windows first; other platforms when someone asks.

## The meta-rule: prove each gate bites

Once, per gate: deliberately break the thing and confirm the gate catches it.
Re-run whenever CI config changes.

This is the single highest-value hour in the plan. Most projects with "strict CI"
have at least one gate that has silently passed everything since a config path
moved.

### It paid for itself immediately

The first run of the wired gates, on 2026-10-20, found **three defects — two of
them gates that reported success while checking nothing:**

| What happened                                                      | Cause                                                                                                                                                                | Fix                                                                                                      |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Boundaries reported `✔ no violations` having cruised **0 modules** | dependency-cruiser 18 requires `typescript <7.0.0`; TS 7.0.2 was installed                                                                                           | TypeScript pinned to 6.0.3. A working gate beats a newer compiler; revisit when depcruise supports TS 7. |
| Licences reported ok having checked **0 dependencies**             | The scripts derived the repo root from `import.meta.url.pathname`, which leaves a space percent-encoded on Windows (`/D:/my%20projects/...`), so every lookup missed | `fileURLToPath`. Purity had the same bug, hidden behind a silent `catch`.                                |
| Boundaries did **not** catch `core` importing `crdt`               | The import was undeclared, so pnpm made no symlink, so depcruise reported `couldNotResolve` — and every path-based rule silently failed to match                     | Added a `not-to-unresolvable` rule. An unresolvable import is one the boundary rules cannot judge.       |

Two lessons, both now encoded:

1. **A gate must report what it checked, not just pass.** Every gate prints a
   count, and a count of zero is a failure rather than a checkmark. Both silent
   failures above were invisible until the counts existed.
2. **Prove the realistic violation.** The first boundary proof used an
   _undeclared_ import, which exercised a different path than the real mistake.
   Both cases are now proven: undeclared (`not-to-unresolvable`) and declared
   (`core-no-crdt`, `core-depends-only-on-schema`).

## 1 — Boundaries, purity, licences

One CI step, three checks, all config-driven:

- **Dependency direction** (`dependency-cruiser`): no forbidden edges. Arrows
  point only downward through the package list in [01](01-architecture.md).
- **`core` purity**: no `node:*`, `fetch`, DOM, CRDT, clock or RNG imports inside
  `packages/core`. This is the rule AI-generated code violates first and most
  casually, which is exactly why it's machine-checked.
- **Licence allowlist** per package, from [06](06-licensing.md). No
  AGPL dependency may reach an Apache-licensed package. Cheap to run, and a
  mistake here cannot be undone once released.

## 2 — Types and tests

| Check                                      | Threshold                   |
| ------------------------------------------ | --------------------------- |
| `tsc --strict`, `noUncheckedIndexedAccess` | zero errors                 |
| Vitest unit + integration                  | all pass                    |
| fast-check property tests                  | all pass, 1000 runs minimum |
| Ajv schema validation                      | every corpus file validates |

The weakest of the nine: "tests pass" says nothing about whether the tests would
notice a bug. Mutation testing is the first thing to restore if `core` gets
intricate.

**Demonstrated, not theoretical.** The undo property test passed 500 runs on its
first attempt, and rule 7 says to distrust that. Five deliberate breaks were
tried; **two survived** — a move inverse that forgot its original index, and a
delete inverse that forgot the `blockedBy` references it stripped. The generator
had never produced a mid-position move in a multi-child parent, and never set
`blockedBy` at all. Both now have deterministic tests alongside the property
test, and a third break (losing removed relations) is covered too.

The lesson generalises: a property test is only as strong as its generator, and
the only way to find out how strong that is, is to break the code on purpose.

## 3 — Format integrity

| Invariant                  | Test                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Determinism                | `serialise(parse(b))` byte-identical, every corpus file                                                                                                                                                                                                                                                                                                                                                           |
| Round trip                 | `parse(serialise(doc))` structurally equal to `doc`                                                                                                                                                                                                                                                                                                                                                               |
| Unknown field preservation | `ext` keys survive a parse/serialise cycle untouched                                                                                                                                                                                                                                                                                                                                                              |
| **CRDT/JSON duality**      | **Enforced.** `project(crdt_state) === document.json` byte-for-byte, after every operation of a 300-run random sequence, and through a save-and-reopen round trip. See [ADR-0014](adr/0014-effects-are-derived-by-diffing.md). Proven to bite against five breaks: dropped placement effects, node data never updated, relations never removed, deletes in the wrong order, and a projection dropping provenance. |
| Markdown projection        | `parse_md(project_md(doc)) === doc` for the lossless subset                                                                                                                                                                                                                                                                                                                                                       |

## 4 — Migrations both ways

Every pinned corpus version migrates **up and back down**, on every commit.

The down-migration matters more than it looks: if I upgrade, dislike something
and want to retreat, a format I can't retreat from is a trap I built for myself.

## 5 — Crash safety

**Built and green.** The gate most editors don't have, and the one whose absence
loses data.

A container is several files and no filesystem renames several files atomically,
so `persist` uses a write-ahead journal with exactly one commit point: stage
every file, write the journal, then rename. Before the journal, roll back; after
it, roll forward. A journal too torn to parse reads as "commit point not
reached", which is the safe interpretation.

| Sweep                                          | Coverage                               |
| ---------------------------------------------- | -------------------------------------- |
| Crash at every mutating operation              | exhaustive                             |
| Torn write at every write                      | exhaustive                             |
| **Crash during the recovery itself**           | exhaustive × 6 repair steps            |
| Corrupt staged file with a valid journal       | direct                                 |
| Journal naming staged files that have vanished | direct                                 |
| Half-installed committed save                  | direct — must fail loudly, never guess |
| Real filesystem, with `fsync`                  | 8 injection points                     |

The hybrid detector is sharp: `meta.json` carries the hash of `document.json`,
so if one landed from the new save and the other didn't, the hash disagrees and
`externallyEdited` flips. A hybrid cannot hide.

The sweep also asserts that **both** outcomes actually occur — some crashes
leave the old document, some the new. All-old would mean nothing ever commits;
all-new would mean the old version is destroyed before the new one is safe.
Either would be a commit point in the wrong place.

### What it does not cover

Stated plainly, because a gate whose limits are unknown gets over-trusted.

Faults are injected at the `FileStore` boundary, not by killing a process. That
exhaustively tests **our commit protocol**, which is where the bugs we can fix
live. It does **not** test the operating system: write reordering, or an `fsync`
that lies about durability. Those need a real kill-and-reboot harness, which is
a separate and much slower thing, and is not built.

Also: **Windows cannot `fsync` a directory handle**, so `NodeFileStore` skips
that call there and directory-entry durability is weaker on the primary
platform. The protocol is correct; the platform guarantee underneath it is
thinner than on Linux or macOS.

**The browser build cannot flush at all.** `BrowserFileStore` (the Edge app,
`apps/web`) writes through the File System Access API, which has no flush for
a folder the user picked. A save survives the browser or the app crashing; it
does not survive a power cut before Windows writes it back - where the Tauri
store's `sync_all()` would have. That is the one guarantee the Edge build gives
up. Everything else holds, and was checked rather than assumed:

- swept at the store's OWN steps against a fake of the API that crashes between
  any two browser calls - a rename here is a write, a swap and a delete - with
  the same old-or-new, never-a-mix property (`browser-store.test.ts`);
- and in a real Chromium, gate 5's `FaultStore` wrapped round the real store
  on the real API: all 15 crash points of a save recovered to the old or the
  new document, rolling back before the commit point and forward after it;
- renames do not use `move()`, whose behaviour onto an existing file differs
  between implementations: the target is rewritten - atomically, through the
  API's swap file - and the source deleted, which hash-based recovery finishes
  if a crash falls between the two.

Two of the recovery states — a corrupt staged file, and a journal whose staged
files have vanished — are **unreachable by any crash**, since the journal is
written after the payloads. They defend against bit rot and outside
interference, so they are tested directly rather than left as dead code that
looks covered.

### Proven to bite

Three deliberate breaks, each caught:

| Break                                                           | Result |
| --------------------------------------------------------------- | ------ |
| Recovery can never find the journal (no effective commit point) | caught |
| Roll forward without verifying staged-file hashes               | caught |
| Rename before the commit point                                  | caught |

## 6 — CRDT convergence

**Built and green.** 40 histories on every push (~8s); `pnpm gate:fuzz-long`
runs the long sweep, measured at **100,000 operations in 365s with zero
failures**, so the 10⁶ nightly target is about an hour. A failing seed is
reproducible from the seed alone and is shrunk by binary search on operation
count before being reported.

The fuzzer found three defects on its first real run, none of them in Loro —
see [04](04-collaboration-and-crdt.md). The most useful was that the format's
`order` field could not be Loro's fractional index
([ADR-0013](adr/0013-order-keys-are-derived-not-crdt-metadata.md)), which is
exactly the sort of thing that is cheap to change now and a migration later.

It stays in CI permanently as the regression suite against future Loro upgrades,
which is the standing mitigation for [R9](10-risk-register.md).

The fuzzer from [04](04-collaboration-and-crdt.md), short on every commit,
longer nightly. Random operation sequences across simulated replicas —
create, delete, move, reparent, reorder, text edit, field set — delivered in
random orders with partitions, duplicates and replays. Then assert:

- **Convergence** — all replicas' `document.json` byte-identical
- **Invariants** — single root, acyclic, all references resolve
- **No lost topics** — every created-and-not-deleted topic reachable from root.
  _Orphaning is data loss even when the structure is valid_, and this is the
  assertion a library's own test suite will not have run for my schema.
- **No duplication**

Failing cases are shrunk and committed as named regression tests.

## 7 — Unicode

Serbian text will break something in week one, so the corpus carries it from
M1: Latin and Cyrillic Serbian (ćčšđž / ћчшђж), RTL, CJK, emoji ZWJ sequences,
combining marks and bidi control characters. Asserted through rendering,
serialisation round-trip and the Markdown projection.

## 8 — Agent safety

Deterministic assertions about my own output, from M2:

- Every payload in `docs/corpus/injection/` is returned inside a correctly-formed,
  nonce-delimited envelope, and escapes it under no encoding — unicode, bidi
  controls, nested delimiters, forged nonces.
- No tool result ever carries an authority or permission field.
- The Markdown projection of every payload reparses to the identical model.
- Hostile documents' rules are **inert and resolve to no binding** — no execution
  on open ([ADR-0010](adr/0010-imported-rules-are-quarantined.md)).
- Parser fuzzing on `.mmap`, `.xmind`, `.mm`, OPML, draw.io, Markdown and the
  container. **Importers parse hostile input by definition** — a `.mmap` arrives
  by email. Zip slip, zip bombs, XML entity expansion, billion laughs, malformed
  UTF-8, pathological nesting.

Model-behaviour testing is separate and is never a substitute for the envelope
being correct.

## 9 — Performance budgets

**Layout portion built and green.** Median of several runs after warm-up, via
`pnpm gate:perf`:

| Scenario             | Measured     | Budget                      |
| -------------------- | ------------ | --------------------------- |
| Layout 1,000 topics  | **2.5 ms**   | 30 ms                       |
| Layout 10,000 topics | **15–19 ms** | 250 ms                      |
| Layout 50,000 topics | **108 ms**   | none (deferred by ADR-0011) |

### CRDT import: from 68 seconds to 56 milliseconds

Opening a map seeds a CRDT from the whole document. It was never benchmarked,
and it took **68 s at 1,000 topics**; at 10,000 it did not finish in five
minutes, so the dev harness's largest size hung the page. Three costs, found by
profiling, fixed in `crdt` and `core`:

| Cause                                                                                                                          | Fix                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Every effect found its node by scanning the whole tree across the WASM boundary - a JS wrapper per node per lookup. Quadratic. | An index from topic id to Loro node id, checked against the tree on every hit and rebuilt after an import. |
| `diffToEffects` checked `added.includes(id)` once per child: quadratic, and ~1.6 s at 10k on its own.                          | A `Set`.                                                                                                   |
| Each new topic wrote a delete for every field it lacked, and Loro records a delete of a missing key as an operation.           | Skipped on nodes no other replica can have seen yet; elsewhere unchanged, so merges resolve as before.     |

| Scenario             | Before             | After                         | Budget                |
| -------------------- | ------------------ | ----------------------------- | --------------------- |
| Import 1,000 topics  | **68,245 ms**      | **56–64 ms**                  | 150 ms (open, whole)  |
| Import 10,000 topics | did not finish     | **617–780 ms**, 10–20× the 1k | under 30× (see below) |
| Stored history, 10k  | 140,002 operations | 40,002                        | -                     |
| Snapshot size, 10k   | 1.13 MB            | 615 KB                        | -                     |

The 10k import is asserted **not to go quadratic** - under 30× the 1k time,
comparing the fastest run of each, since load only ever adds time. It
measures 10–20×, a little worse than linear; the quadratic was ~100× and the
array scan alone 38.6×. It is held to that rather than to a budget, because it does not yet fit the real one: opening a 10k
map has 600 ms to first paint, and the import alone is about that. With layout,
real-font measurement (ADR-0018) and the duality check still to come, the
**10k open budget is not met.** The 1k budget is.

None of it changes what the CRDT does, which the convergence fuzz checked
directly: **100,000 operations - 1,000 histories of 100 - with no failure**
(`CP_LONG_FUZZ=1 CP_FUZZ_SEEDS=1000 CP_FUZZ_OPS=100`, 793 s on a loaded
laptop), a tenth of the nightly run - plus 20 histories of 300, which give the
index more merges per history to go stale across.

Measured on a laptop under other load, and only meaningful with a garbage
collection between runs: every node the import touches is a WASM object freed
when its wrapper is finalized, and without collecting, five back-to-back 10k
imports slowed from 871 to 1,978 ms. The perf config passes `--expose-gc` for
that reason.

### One edit at 10k: from 677 ms to 131 ms

Once opening worked, editing was the next wall. Every edit ran the duality
check - project the whole CRDT, serialise both documents, compare - inside
the edit, and `diffToEffects` stringified every topic to find the one that
changed. One rename at 10k topics, measured in Node:

| Step                | Before     | After                      |
| ------------------- | ---------- | -------------------------- |
| `apply`             | 17.8 ms    | 17.5 ms                    |
| `diffToEffects`     | 41.9 ms    | **15.2 ms**                |
| CRDT `applyEffects` | 0.7 ms     | 0.8 ms                     |
| duality check       | **399 ms** | at idle, off the edit path |
| layout              | 47 ms      | 54 ms                      |

Through the real `MapView.run` in the browser, median of five renames:
**677 ms before, 131 ms after.**

- **The duality check runs at idle** (`requestIdleCallback`, with a 1 s
  deadline), coalesced: five edits in a burst cost one check. The indicator
  reads `checking` until it answers - never `ok` for a state nobody has
  checked. A CRDT made to silently drop one edit still turned it `BROKEN`,
  just after the edit rather than during it.
- **`diffToEffects` skips what cannot have changed.** `apply` returns
  untouched topics as the same objects, so step 5 skips them by reference
  before serialising anything; and when nothing was added, removed, moved
  or reordered, the structural steps are skipped outright - exact, because
  sibling order keys are unique (invariant 5). The duality property test
  fails if either shortcut is made unsafe.

**The 16 ms single-edit budget is still not met at 10k.** What is left -
`apply`, the diff, layout and the repaint - is each a whole-document pass,
and closing it means passes proportional to the change: the incremental work
this document already deferred to the renderer, and an `apply` that reports
what it touched.

### Benchmarks run alone, and that is not a detail

Run alongside the other suites, the same 10k layout reported **50 ms** and 50k
reported **289 ms** — two to three times worse. Vitest runs files in parallel
workers, so a benchmark sharing the machine measures CPU contention rather than
the code.

Gate 9 therefore has its own config and its own command: one fork, no file
parallelism, excluded from `pnpm test`. The rule above was "a budget without a
fixed machine is noise"; it needs a quiet machine too, and the first figures
recorded here were quietly wrong for exactly that reason.

### It found two real bugs on its first run

| Bug                                                    | Effect                                                 |
| ------------------------------------------------------ | ------------------------------------------------------ |
| BFS used `queue.shift()`, which is O(n) on an array    | quadratic: 50,000 topics took **2,843 ms**             |
| `Math.max(0, ...ring)` spread a whole ring into a call | a RangeError waiting for a wider tree, not merely slow |

Fixing both took 50k from 2,843 ms to 90 ms — **31×** — and removed a latent
crash. Neither would have surfaced from the 1k and 10k cases alone, which is
the argument for measuring a size beyond the budget table.

### The 16 ms question, answered with evidence

A full recompute at 10k measures 15–19 ms across runs, which STRADDLES the 16 ms
frame - too close to call either way.
Profiling settled where the time goes, and it is not where it looked:

```
whole layout:      20.3 ms
measurement:        1.8 ms   (9%)
output map:         1.1 ms   (5%)
input sort:         1.4 ms   (7%)
everything else:   17.8 ms   <- string-keyed Map passes
```

So caching measurements buys almost nothing. The cost was `Map`s keyed by
`TopicId`, consulted in every pass; moving the internals to dense integer
indices and typed arrays is what produced the numbers above. About five
string-keyed passes remain, reducible to two — a known, bounded optimisation
available when something needs it.

**Incremental layout is deliberately not built yet.** Radial layout is globally
coupled — one inserted topic changes leaf counts up the ancestor chain, which
changes sectors, which changes radii — so incrementality buys little for
structural edits while costing dirty tracking and a class of staleness bugs.
The edit-to-repaint budget also includes rendering, which does not exist, so the
choice between incremental layout and dirty-region rendering cannot be measured
yet. It belongs with the renderer, and this measurement is what it should be
decided against.

Sized to maps I actually have. 50k-node budgets go back in if my own maps get
that big.

| Scenario                            | 1k nodes | 10k nodes |
| ----------------------------------- | -------- | --------- |
| Open to first paint                 | 150 ms   | 600 ms    |
| Full layout recompute               | 30 ms    | 250 ms    |
| Single edit to repaint              | 16 ms    | 16 ms     |
| Save                                | 50 ms    | 200 ms    |
| `get_outline` depth 3               | 10 ms    | 20 ms     |
| Derived re-evaluation (incremental) | 5 ms     | 16 ms     |
| Memory                              | 80 MB    | 250 MB    |

The 16 ms single-edit budget at 10k nodes is the one that forces incremental
layout and a spatial index to exist early rather than arriving as an M3 rewrite.
Set at the frame boundary deliberately.

Benchmarks run on my own machine spec, pinned in CI config. A budget without a
fixed machine is noise.

## The corpus

`docs/corpus/` is the closest thing this project has to a definition of correct.

```
docs/corpus/
├── PROVENANCE.md          where each file came from
├── mmap/                  real MindManager files, by version
├── xmind/ mm/ opml/ drawio/
├── mapora/                 our format, one directory per pinned formatVersion
├── synthetic/             1k / 10k node generated documents
├── unicode/               Serbian, RTL, CJK, emoji, combining marks, bidi
├── injection/             red-team payloads
└── adversarial/           malformed, truncated, hostile archives
```

Acquiring real `.mmap` files is **M0 work**: my own library first, which I have,
plus any others I can legitimately obtain. Fidelity cannot be measured against
files I invented.

## Fidelity scoring

`mapora fidelity in.mmap` reports per-feature coverage — topics, structure,
task fields, markers, relations, notes, attachments, styling, layout — as
percentage preserved, with an explicit list of what was dropped. Imported
SmartRules are reported as quarantined, not dropped.

**Moved to M1** from M3: it says what an import would lose before anyone
relies on it.

## CI shape

| Trigger           | Runs                                                                |
| ----------------- | ------------------------------------------------------------------- |
| Pre-commit        | format, types, affected unit tests — under 10 seconds               |
| Every push        | every wired gate, short fuzz, short convergence (`pnpm test`)       |
| Every push, alone | gate 9 (`pnpm gate:perf`) — one fork, no parallelism                |
| Nightly           | long fuzz, long convergence, full migration matrix, crash injection |

Pre-commit stays under about 10 seconds or I'll bypass it, and a bypassed gate
is worse than no gate because it still gets counted as protection.
