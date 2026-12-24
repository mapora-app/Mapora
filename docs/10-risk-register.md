# 10 — Risk register

Every risk has a trigger to watch for and a **spike with a milestone** — not a
hope. An unresolved decision lives here with a date, never as a `TODO` comment
that outlives the window in which the decision was still reversible.

Severity is cost-if-realised, not likelihood.

Re-prioritised by [ADR-0011](adr/0011-built-for-the-author-first.md). With the
author as the user, **scope becomes the thing most likely to kill the
project.**

---

## R1 — The plan is bigger than one person

**Severity: critical.** Now the top risk. Every month I use it is a return. What kills it is a
scope I never finish, and the first version of these documents was a worked
example of exactly that.

- **Mitigation:** [ADR-0011](adr/0011-built-for-the-author-first.md) cut ~40% of
  the plan; the gate list went from 25 to nine; M4 is gone. The
  [not-doing list](00-product-brief.md) is explicit so items can't creep back
  silently. Milestone exit criteria forbid starting the next one.
- **Trigger:** two consecutive months with no exit criterion newly met. Or
  catching myself building something from the not-doing list.
- **Response:** cut scope inside M3 — fewer layouts, fewer converters — before
  cutting any of the nine gates. The gates are what let one person maintain this
  across years; they are the last thing to go, not the first.

## R2 — CRDT tree-move semantics disappoint

**Severity: RESOLVED (2026-10-20).** The fuzzer was built and run: 100,000
operations across 1,000 histories and 3 replicas, with partitions, duplicate
delivery and replays. Zero failures on all seven properties. Loro holds, the Yjs
fallback is not needed, and the fuzzer stays in CI as a standing regression
suite (gate 6) against future Loro upgrades. The findings are recorded in
[04](04-collaboration-and-crdt.md) and
[ADR-0013](adr/0013-order-keys-are-derived-not-crdt-metadata.md).

Original assessment follows.

**Severity was: critical.** Moving a branch is the core operation. A [measured
benchmark](https://github.com/giosuel/imaginarium/pull/16) shows Yjs (via Yrs)
and Automerge both produce cycles on concurrent reciprocal moves; Loro does not.
But Loro is young and that benchmark is third-party, not mine.

- **Spike (M0):** build the convergence fuzzer _before_ committing. 10⁶
  operations across simulated replicas with partitions, duplicates and replays.
  Assert convergence, invariants, **no lost topics**, no duplication.
- **Trigger:** any invariant violation, orphaned topic, or divergence.
- **Fallback:** Yjs plus my own move-safe tree layer with deterministic
  cycle-breaking, specified in [04](04-collaboration-and-crdt.md) with its honest
  cost.
- **Mitigation:** the CRDT sits behind a port, so the fallback swaps an adapter
  rather than the product.

## R3 — Losing my own maps

**Severity: critical, now substantially mitigated (2026-10-20).** The commit
protocol and gate 5 are built: exhaustive crash injection at every mutating
operation, torn writes, crashes during recovery, and a real-filesystem pass -
all green, and the gate proven to bite against three deliberate protocol
breaks. What remains unmitigated is the operating system underneath: write
reordering and a lying `fsync` are not tested, and Windows cannot `fsync` a
directory handle at all. See [08](08-quality-gates.md), "What it does not
cover".

Still critical rather than resolved, because two-way migrations (gate 4) are not
built yet and a format I cannot retreat from is its own way of losing maps.

Original assessment follows.

**Severity was: critical**, and the one that would actually hurt. I'll accumulate
hundreds of documents in a format only my own code can write.

- **Mitigation:** never overwrite in place; journal plus atomic rename; the
  crash-injection suite (gate 5); two-way migrations (gate 4) so an upgrade I
  dislike is retreatable; `document.json` readable with nothing but a JSON parser
  if my code ever fails me entirely.
- **Trigger:** any crash-injection failure, or any hybrid document observed.

## R4 — `.mmap` import falls short

**Severity: RESOLVED (2026-10-20).** A real file was inspected and every
secondary-source claim held. The schemas ship inside the archive, so the
importer is schema-driven rather than reverse-engineered, and topic `OId` is
base64 of 16 bytes - the same 128 bits as our own canonical id, so identity can
be preserved exactly and re-import becomes a repeatable sync rather than a
one-shot conversion. Findings in [corpus/MMAP-STRUCTURE.md](corpus/MMAP-STRUCTURE.md).

Original assessment follows.

**Severity was: high.** I need my own library to come across. Secondary sources say `.mmap` is a zip containing
`Document.xml` and an `xsd/` folder with the schemas themselves — which would be
a considerable gift. Unverified.

- **Spike (M0):** unzip 20 real files across MindManager versions. Confirm the
  layout, whether schemas are really present, and per-feature coverage. Write the
  structure up **in my own words**.
- **Trigger:** schemas absent, or an undocumented binary section carrying
  meaningful content.
- **Mitigation:** fidelity scoring in CI from M1, so regressions surface the week
  they happen.
- **Legal:** interoperability purpose; never commit or vendor third-party XSDs.

## R5 — Markdown projection loses data

**Severity: high.** The classic silent-data-loss path: an agent regenerates the
file, drops what it couldn't represent, reports success.

- **Mitigation (designed, not deferred):** the projection is declared lossy with
  an explicit lossless subset; whole-file writes rejected outside it; unknown
  attributes preserved into `ext`; agent writes normally go through the semantic
  toolset ([ADR-0007](adr/0007-markdown-is-a-projection.md)).
- **Spike (M2):** round-trip fuzzer including adversarial text containing
  attribute syntax and comment markers.
- **Trigger:** any fuzz case where a round trip is not the identity.

## R6 — Automation amplifies prompt injection

**Severity: high.** Rules that run agents turn injection from "an agent might be
misled" into "untrusted content executes an agent holding my credentials". Lower
blast radius than it would be with a team, but my Jira and my files are still on
the other end.

- **Mitigation (M3):** rules cannot grant authority, only invoke a human-created
  binding; content-triggered runs cap at `suggest`; only humans activate rules
  containing `agent.run`; least reach via declared scope; full causal audit.
  See [11](11-rules-and-automation.md).
- **Trigger:** any path by which document content influences an agent's
  privileges.

## R7 — Documents carrying rules become macro viruses

**Severity: high.** Rules live in documents so they travel; documents arrive by
email. Without a guard, **opening a file means executing it**.

- **Mitigation:** [ADR-0010](adr/0010-imported-rules-are-quarantined.md) —
  imported rules inert until explicitly activated; bindings never travel.
- **Gate:** hostile documents in the red-team corpus; CI asserts none executes
  and none resolves to a binding.
- **Trigger:** any rule executing from an imported document without a human act.

## R8 — Rule loops and runaway agent cost

**Severity: medium.** An effect rule writing a field another triggers on
cascades, and with agent runs in the loop the cost is a bill, not just CPU.
Lower severity solo — my own budget, my own blast radius.

- **Mitigation:** authoring-time static cycle analysis; depth limit; per-rule and
  per-document budgets with hard stops; dry-run before activation.
- **Trigger:** a budget hard stop firing, or a rule graph hitting the depth limit
  in normal use.

## R9 — Loro's maturity

**Severity: medium.** Past 1.0 with a stabilised core format and MIT production
packages, but far less production mileage than Yjs and a still-settling API.

- **Mitigation:** port boundary; pin the version; the R2 fuzzer as a standing
  regression suite across upgrades.
- **Trigger:** a breaking change to its data format, or the project going quiet.

## R10 — Effect rules execute once per replica

**Severity: medium**, down from high — with one user and few devices, the window
is small. Still silent when it happens: four identical Jira tickets, no error.

- **Mitigation:** derived rules run everywhere (pure, harmless); effect rules on
  exactly one executor, with idempotency keys from
  `(rule, trigger change, topic)`.
- **Trigger:** any duplicated effect in the convergence fuzzer.

## R11 — Canvas performance in WebKitGTK

**Severity: deferred**, down from high. Windows uses WebView2, which is Chromium,
so the risk only materialises if I ever ship Linux.

- **Action:** none now. Re-rate when a non-Windows build is actually wanted.

## R12 — Loro's AGPL server components

**Severity: deferred**, down from high. Parts of Loro's protocol repo's Rust
workspace are AGPL, which the Apache-licensed engine must not link — but
[ADR-0011](adr/0011-built-for-the-author-first.md) deferred the server
indefinitely.

- **Mitigation already in place:** CRDT behind a port, plus the per-package
  licence allowlist in gate 1.
- **Action:** establish the exact AGPL scope only if a server is ever built.

## R13 — Windows blocks the app because it is unsigned

**Severity: high. Realised on the development machine, 2026-10-21.** Smart App
Control is on here (`VerifiedAndReputablePolicyState = 1`), and it refuses to
execute unsigned binaries. Rust compiles a build script to a fresh unsigned
`.exe` for most crates, so `cargo build` fails on `apps/desktop` with
`os error 4551` before reaching our own code. Moving `CARGO_TARGET_DIR` under
the user profile changes nothing: the check is on the binary, not the path.

Two distinct problems, and the second is the one that matters:

- **Building.** Smart App Control can be turned off, but NOT back on without
  resetting Windows, so this is the author's decision and not a step to take
  casually. A VM or a second machine avoids the dilemma.
- **Shipping.** The same policy is on by default on new Windows 11 installs.
  An unsigned `Mapora.exe` is therefore blocked for anyone else in the same
  position - which makes code signing a prerequisite for distribution rather
  than a polish item.

- **Mitigation:** none needed for the TypeScript engine, the CLI or the dev
  harness, none of which are affected - the whole stack is verifiable without
  the shell today. And for USING it: the browser build (`apps/web`) runs in
  Edge, which is signed, installs as an app and works offline. It gives up one
  thing - a save cannot be flushed to disk; see gate 5 - and needs no signing
  and no change to Smart App Control.
- **Trigger:** wanting to run the desktop app, or releasing builds.
- **Response:** building is solved - since 2026-11-07 the installer is built on
  a GitHub Windows runner (`.github/workflows/desktop.yml`), where Smart App
  Control is not on. For running it, the same workflow makes an MSIX package
  for the Microsoft Store, which signs what it publishes
  ([ADR-0030](adr/0030-the-desktop-app-ships-through-the-microsoft-store.md)).
  Azure Artifact Signing verifies individuals in two countries only. Open until a
  Store build has run on the development machine.

## R14 — An agent with a shell gives itself write access

**Severity: medium. Realised in a trial, 2026-11-16.** Suggest mode binds an
agent I start that way. An agent with a shell on my machine can start
Mapora's server itself, and until ADR-0032 got direct writes by naming no
level. It was a scratch map; on the real one it would have been twelve
topics I had not agreed to, all attributed, none hidden.

- **Mitigation:** writing directly needs my allowance for that map, given
  at a terminal or in the desktop app behind a Windows dialog, and kept in my
  profile, never in the map
  ([ADR-0032](adr/0032-direct-agent-writes-need-the-persons-say.md),
  [ADR-0033](adr/0033-the-map-decides-and-the-app-holds-the-switch.md)).
  Where I have not given it, an agent suggests. The
  refusals tell an agent it is my decision and not to look for another way.
  Every change names the agent that made it, and the open app says what
  arrived from whom.
- **What is left:** an agent that means to can still edit the list, the
  map's files or Mapora's code - it runs as me. Nothing inside my account
  stops that.
- **Trigger:** an agent's changes arriving in a map I did not allow, or the
  list in my profile naming a map I did not add.
- **Response:** run agents under another account, or in a sandbox that
  cannot write to my maps or my profile, so that Mapora's server is the only
  way in.

---

## Dropped

Recorded so the removal reads as deliberate.

| Risk                           | Why dropped                                                          |
| ------------------------------ | -------------------------------------------------------------------- |
| Trademark conflict on the name | Downgraded to a note: a personal tool renames cheaply. See ADR-0029. |

---

## Open questions

| #      | Question                                                               | Decide by |
| ------ | ---------------------------------------------------------------------- | --------- |
| ~~Q1~~ | **Resolved: yes.** Four schemas, inside every archive.                 | done      |
| ~~Q2~~ | **Resolved:** directory form only in M1; zip is additive and deferred. | done      |
| ~~Q3~~ | **Resolved: import only.** See ADR-0016.                               | done      |
| Q4     | Formula language: spreadsheet-style or expression DSL?                 | M2        |
| Q5     | Do I import MindManager SmartRules, or only report them quarantined?   | M3        |
| ~~Q6~~ | **Resolved: the source is open**, as Mapora. See ADR-0039.             | done      |

Q3 is worth more than it looks. Export to a competitor's format is the strongest
possible proof of "no lock-in" — and, more immediately, it's my own escape hatch
if I abandon this. Decide it deliberately rather than letting it be settled by
whichever is easier to build.
