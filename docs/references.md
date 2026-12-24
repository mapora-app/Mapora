# References

Sources behind the load-bearing technical claims in this plan, so they can be
re-checked rather than taken on trust. Each is recorded with how much weight it
can carry.

## CRDT tree moves ([ADR-0002](adr/0002-crdt-library.md))

| Source                                                                                                                                                                                         | Weight                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| [Movable tree CRDTs and Loro's implementation](https://news.ycombinator.com/item?id=41099901) — includes comment from a Loro developer on per-operation parent-ID overhead and its compression | primary-ish; author is on the project                                                                                  |
| [Loro tree documentation](https://loro.dev/docs/tutorial/tree)                                                                                                                                 | primary                                                                                                                |
| [imaginarium PR #16 — CRDT benchmark: Loro vs Yrs vs Automerge](https://github.com/giosuel/imaginarium/pull/16)                                                                                | **the reciprocal-move result**; third-party, single run — reproduce it ourselves in the M0 fuzzer before relying on it |
| [Extending JSON CRDTs with Move Operations](https://arxiv.org/pdf/2311.14007) (Da & Kleppmann)                                                                                                 | peer-reviewed; why delete-plus-reinsert differs under concurrency                                                      |
| [Introducing Support for Move Operations in Melda CRDT](https://arxiv.org/pdf/2503.04811)                                                                                                      | corroborates Automerge's move requirements                                                                             |
| [Yjs vs Loro thread](https://discuss.yjs.dev/t/yjs-vs-loro-new-crdt-lib/2567)                                                                                                                  | ~2 years old; treat details as dated                                                                                   |

**Explicitly not relied on:** a "Yjs vs Automerge vs Loro: CRDT Libraries 2026"
comparison page whose performance figures and library descriptions conflict with
Loro's own documentation.

## Loro maturity and licensing (ADR-0002, risk R5)

| Claim                                                                                                                                | Source                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Core is MIT, 1.16.x current                                                                                                          | [loro-crdt on npm](https://www.npmjs.com/package/loro-crdt), [loro crate](https://crates.io/crates/loro) |
| Past 1.0, core data format stabilised, production JS/WASM + Rust packages                                                            | [Loro: now open source](https://www.loro.dev/blog/loro-now-open-source)                                  |
| Ephemeral presence in the JS stack over the same connection; not in the Rust crate                                                   | [Loro Protocol](https://loro.dev/blog/loro-protocol)                                                     |
| `loro-websocket` is MIT; the protocol repo's Rust workspace is AGPL; servers described as minimal, for local testing or self-hosting | [loro-dev/protocol](https://github.com/loro-dev/protocol)                                                |
| Sync-engine thinking, and a newer CRDT ("Flock") not yet released                                                                    | [CRDTs are not enough](https://loro.dev/blog/crdt-is-not-enough)                                         |

**Open question Q1:** the exact AGPL scope of that Rust workspace was not
verified beyond a single line. Establish it in M0 before any server code.

## MindManager SmartRules, rollup and formulas ([11](11-rules-and-automation.md), [ADR-0009](adr/0009-rules-derived-vs-effect.md))

Official documentation is thin; the third-party reviews date from 2018–19, so
the feature list may lag current versions. Confirm against a current install
during the M3 design.

| Claim                                                                                                                                                                                | Source                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SmartRules are trigger / condition / effect; priority resolves conflicts; hidden topics excluded by default                                                                          | [Mindjet help: use SmartRules](https://onlinehelp.mindjet.com/help/MindManager/21/EN/use_conditional_formatting.htm)                                                                                                                                                                                                                               |
| Triggers cover task dates, progress, priority, icons, tags, link and attachment counts; meet-all / meet-any; effects cover formatting, icons, resources, tags, priority and progress | [MindManager 2019 power filtering and SmartRules comparison](https://sociamind.com/wp-content/uploads/2018/11/mindmanager-2019-power-filtering-and-conditional-formatting-features-comparison-v2-a4.pdf), [SmartRules outsmart Power Filters](https://sociamind.com/2019/01/29/whats-new-in-mindmanager-2019-1-smartrules-outsmart-power-filters/) |
| Event–condition–action as a general pattern                                                                                                                                          | [Event condition action](https://en.wikipedia.org/wiki/Event_condition_action)                                                                                                                                                                                                                                                                     |

### The six frustrations we design against

All user-reported on MindManager's own community forum — treat as real
complaints, not as verified product behaviour. Their value is as evidence that
these pain points matter to people already paying.

| Complaint                                                                                                                                         | Source                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Rollup deletes the parent topic's authored due date; checklists are treated as tasks                                                              | [Exclude branches from task roll-up](https://community.mindmanager.com/comments/1748/vote/toggle)                                         |
| No way to exclude a branch or topic from rollup (feature request, voting open)                                                                    | same                                                                                                                                      |
| Rollup ignores filtering; formulas honour it; the two don't coexist                                                                               | [Ignore rolled-up progress values in formulas](https://community.mindmanager.com/topic/1252-ignore-rolled-up-progress-values-in-formulas) |
| Formulas work only on numeric topic properties — not dates, not durations, not numbers in text; durations stored as decimal hours as a workaround | same, and [how to sum hours](https://community.mindmanager.com/comments/4412/vote/toggle)                                                 |
| Relationship-linked (flowchart) topics don't roll up                                                                                              | [Map roll-up of a flow-chart map](https://community.mindmanager.com/comments/4366/vote/toggle)                                            |
| Resource tracking needs a SmartRule-set property per resource plus a formula to sum them                                                          | [Show used resources under specific topic](https://community.mindmanager.com/comments/511/vote/toggle)                                    |

## `.mmap` format (risk R2, open question Q2)

**All secondary.** No official Mindjet/Corel schema documentation was found.
Everything below must be confirmed against real files in the M0 spike.

| Claim                                                                                                                                                                            | Source                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.mmap` is a zip container                                                                                                                                                       | [MindManager community](https://community.mindmanager.com/topic/3209-one-ans-to-mmai-ai-surgical-editing-of-mmap-via-unzip-llm-modify-rezip-with-timestamped), [filext](https://filext.com/file-extension/MMAP) |
| Contains `Document.xml`, `preview.png`, an `xsd/` folder, and `.bin` entries for embedded objects; typically 7–23 entries, with `MindManagerCore.xsd` and `MindManagerDelta.xsd` | [filext](https://filext.com/file-extension/MMAP), [filext.de](https://filext.com/de/dateiendung/MMAP)                                                                                                           |
| Marker strings `Document.xml`, `MJHI`, namespace `http://schemas.mindjet.com/MindManager/Delta/2003`                                                                             | [filext.de](https://filext.com/de/dateiendung/MMAP)                                                                                                                                                             |
| No official XML import/export round trip appears to exist                                                                                                                        | the community thread above, which requests one                                                                                                                                                                  |

If the in-archive schemas are real and current, the importer is far less risky
than a reverse-engineering effort normally is — which is why confirming it is
M0 work rather than M1 work. Note rule 2 in
[corpus provenance](corpus/PROVENANCE.md): read those schemas, never commit
them.
