# 07 — Engineering constitution

## The diagnosis

Vibe coding's failure is not that code is generated. It is that **generation is
fast and uniform**, so the same casual velocity gets applied to a button colour
and to a file format that every map I ever save will depend on. The cheap
decisions and the irreversible ones get made at the same speed, with the same
amount of thought, and the bill arrives eighteen months later.

There is a second, quieter failure: generated code is _plausible_. It reads
well, it runs, and the tests that came with it pass. Review catches structural
problems badly and catches plausible-but-wrong almost never — especially a
review done by the person who wrote the prompt, who is primed to see what they
asked for.

A third, which this plan itself demonstrated: **the same error can be made at
the planning layer.** The first version of these documents had 25 CI gates,
three-OS support and machinery for organisations, for a tool one person wants
for their own work. Over-planning an unvalidated product is over-building it with
extra steps. See [ADR-0011](adr/0011-built-for-the-author-first.md).

So the vaccine has two components, and neither one is "try harder".

## Component 1 — sort decisions by reversibility

### The four one-way doors

These get written specs, ADRs and deliberate thought. They are slow **on
purpose**, and they are cheap now precisely because there is no code yet.

| #   | Door                              | Why it cannot be undone                                                   |
| --- | --------------------------------- | ------------------------------------------------------------------------- |
| 1   | **File format + topic identity**  | Every map I ever save depends on it, and I'll have hundreds               |
| 2   | **CRDT semantics**                | Leaks into format, API and undo; changing it migrates every document      |
| 3   | **Licence + copyright ownership** | Cannot be applied retroactively; what is released stays released under it |
| 4   | **Agent API contract**            | My own automation and scripts become a compatibility obligation on me     |

The product name used to be on this list. It isn't any more — a personal tool
renames cheaply.

### Everything else is a two-way door

Layout algorithms, renderer internals, UI structure, state management, styling,
build tooling, the component framework, the name. **Build these fast.** Accept
imperfect code. Rewrite them when they hurt.

> The rule: **ask "can I undo this in a week?" before deciding how carefully to
> decide.** Nearly everything is a yes. The four that aren't deserve all the
> care the rest don't need.

This is the whole discipline. Applying uniform care means either moving too
slowly to finish or wrecking something permanent. Neither is a tooling problem.

## Component 2 — every rule has a machine

A rule I have to remember is a rule that fails at 1am, under deadline, or on the
day I'm feeling enthusiastic. Every rule below names its enforcer.

Nine gates, chosen on one test: **does it protect my data or my future self?**
Anything that existed to satisfy an organisation or a contributor is gone.

| #   | Pitfall                                                           | Rule                                                                      | Enforcer                                                                                               |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1   | Architecture drift; engine tangled with UI; licence contamination | Dependency direction fixed; `core` is pure; per-package licence allowlist | `dependency-cruiser` + `license-checker` — forbidden edges and licences fail the build                 |
| 2   | Plausible-but-wrong code                                          | Types strict, tests pass                                                  | `tsc --strict` with `noUncheckedIndexedAccess`; Vitest; fast-check property tests                      |
| 3   | Format drift and silent interop loss                              | Deterministic bytes; round-trip identity; unknown `ext` keys preserved    | Property tests over the whole corpus                                                                   |
| 4   | Upgrading traps me                                                | Every format version migrates **up and back down**                        | Corpus migration matrix, every pinned version                                                          |
| 5   | **Losing my own maps**                                            | Never overwrite in place; journal + atomic rename                         | Crash injection: kill at every write syscall, assert recoverability                                    |
| 6   | Concurrent edits corrupting the tree                              | Converge, stay acyclic, lose nothing                                      | Convergence fuzzer — including **no lost topics**, which is data loss even when the structure is valid |
| 7   | Serbian text breaking things in week one                          | Unicode correctness from day one                                          | Corpus carries RTL, CJK, emoji ZWJ, combining marks, bidi controls                                     |
| 8   | Agents acting on hostile content; opened files executing          | Map content is data, never instruction; imported rules inert              | Red-team corpus asserts the response envelope and quarantine                                           |
| 9   | Performance cliffs found late                                     | Budgets from day one                                                      | Benchmarks at 1k and 10k nodes; regression fails CI                                                    |

### Rule 0

> **If a rule cannot be mechanised, it is not written down as a rule.**
> It is either a gate, or a preference, and preferences live in the working rules
> below rather than pretending to be policy.

## What I cut, and when to put it back

Recorded so the trim reads as deliberate rather than forgotten — and so future-me
knows the trigger for restoring each one.

| Cut                                                 | Put back when                                                 |
| --------------------------------------------------- | ------------------------------------------------------------- |
| Mutation testing (Stryker)                          | `core` gets genuinely intricate and I stop trusting its tests |
| Duplication scanning (jscpd), dead-code gate (knip) | The codebase outgrows what I can hold in my head              |
| Three-OS CI                                         | Someone asks for macOS or Linux                               |
| Spec-citation and diff-size CI checks               | Never, solo — these are review-process gates                  |
| `gate-proof/*` branches for all gates               | Keep the _idea_: prove each of the nine bites, once           |
| CLA bot                                             | Outside contributions are taken                               |
| SBOM, supply-chain audit gates                      | I ship binaries to other people                               |
| 50k-node budgets                                    | My own maps actually get that big                             |
| Accessibility automation                            | Other people use it                                           |

The one I'd restore first is mutation testing, because gate 2 is the weakest of
the nine: "tests pass" says nothing about whether the tests would notice a bug.

## Definition of Done

Six items. "It works" is the first, and the five after it are where
vibe-coded features are actually incomplete.

- [ ] Works, against a written spec section where one exists
- [ ] **Undoable**, with provenance recorded
- [ ] **Persists** correctly and survives a crash mid-write
- [ ] **Round-trips** through save/load
- [ ] **Agent-reachable** where meaningful — a human-only feature is a hole in the thesis
- [ ] Keyboard-operable, because that's how I'll actually use it

## Working rules for AI-assisted implementation

The highest-value part of this document, and the cheapest: no infrastructure,
just habits.

1. **Spec before prompt.** If the spec section doesn't exist, write it first.
   Generating code against a vague intent is how I'd discover in month six that
   nobody ever decided what `due` means across timezones.
2. **Write the test from the spec, not from the code.** Never ask for an
   implementation and its tests in one pass — the tests will encode whatever the
   implementation happens to do, and both will look fine.
3. **Hand-write the one-way doors.** The serialiser, the identity scheme, the
   CRDT adapter, the API contract. Generated code is welcome _around_ them.
4. **Vertical slices, never horizontal layers.** One narrow path working end to
   end beats four layers that have never met.
5. **A second implementation means stop.** If something already exists and the
   obvious move is to write another, the existing one is wrong or wrongly placed.
   Fix that instead. This is the most common way an AI-assisted codebase doubles
   in size without gaining function.
6. **Regenerate early, patch later.** Before a module has tests and callers,
   throwing it away is cheap and usually right. Afterwards, regeneration silently
   drops the edge cases I fixed.
7. **A surprising pass is suspect.** A test that passes immediately on a hard
   case usually tests nothing. Break the implementation deliberately and confirm
   the test fails.
8. **Budget deletion time.** One session per milestone that only removes code.
   Nothing may be added during it.
9. **Date the open questions.** An unresolved decision goes in the
   [risk register](10-risk-register.md) with a date, never a `TODO: decide later`
   that outlives the decision's reversibility window.

## What this document is not

It is not a promise of quality. It is a set of constraints chosen so that the
likely failures are **loud and early** rather than quiet and permanent — and,
now, so that the plan is small enough for one person to actually finish.
