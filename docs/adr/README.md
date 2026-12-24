# Architecture decision records

Immutable once accepted. Superseding one means writing a new ADR that
references it — never editing the old one. See
[ADR-0001](0001-record-architecture-decisions.md) for when an ADR is required.

| #                                                                 | Decision                                                   | Status                          | One-way door         |
| ----------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------- | -------------------- |
| [0001](0001-record-architecture-decisions.md)                     | Record architecture decisions                              | accepted                        | —                    |
| [0002](0002-crdt-library.md)                                      | Loro as the CRDT, behind a port                            | accepted, fuzzer-confirmed      | #2                   |
| [0003](0003-canonical-format-and-crdt-duality.md)                 | `.mapora` holds canonical JSON + CRDT state                | accepted                        | #1                   |
| [0004](0004-license-split.md)                                     | Apache engine, AGPL app                                    | accepted                        | #3                   |
| [0005](0005-app-shell-tauri.md)                                   | Tauri 2 as the desktop shell                               | accepted                        | —                    |
| [0006](0006-engine-language-typescript.md)                        | Pure TypeScript engine                                     | accepted                        | —                    |
| [0007](0007-markdown-is-a-projection.md)                          | Markdown is a projection, not a format                     | accepted                        | —                    |
| [0008](0008-topic-identity.md)                                    | Opaque canonical IDs, derived short aliases                | accepted                        | #1                   |
| [0009](0009-rules-derived-vs-effect.md)                           | Rules split into derived (pure) and effect (mutating)      | accepted                        | touches #1           |
| [0010](0010-imported-rules-are-quarantined.md)                    | Imported rules quarantined; humans activate agent rules    | accepted                        | —                    |
| [0011](0011-built-for-the-author-first.md)                        | Built for the author first                                 | accepted                        | re-scopes 0004, 0005 |
| [0012](0012-agent-api-contract.md)                                | The agent API contract                                     | accepted                        | #4                   |
| [0013](0013-order-keys-are-derived-not-crdt-metadata.md)          | `order` is derived position, not CRDT metadata             | accepted                        | refines #1           |
| [0014](0014-effects-are-derived-by-diffing.md)                    | Effects derived by diffing, not emitted per operation      | accepted                        | implements #1        |
| [0015](0015-transclusion.md)                                      | Transclusion, reserved but not implemented                 | accepted                        | #1                   |
| [0016](0016-import-mmap-do-not-export-it.md)                      | Import .mmap, do not export it                             | accepted                        | resolves Q3          |
| [0017](0017-left-right-is-the-default-layout.md)                  | Left/right is the default layout; radial is a view         | accepted                        | corrects 09          |
| [0018](0018-labels-measured-with-real-fonts.md)                   | Labels are measured with the fonts they are drawn in       | accepted                        | fixes a gap in 09    |
| [0019](0019-links-between-maps.md)                                | Links between maps: relative paths, followed when asked    | accepted                        | #1                   |
| [0020](0020-images-and-attachments.md)                            | Images and attachments: files named by their content       | accepted                        | #1                   |
| [0021](0021-two-writers-and-the-first-agent-tools.md)             | Two writers on one map, and the first agent tools          | accepted                        | #1, #4               |
| [0022](0022-notes-pane-and-editor.md)                             | A notes pane, a Markdown editor, and files in notes        | accepted                        | touches #1           |
| [0023](0023-what-agents-and-people-read.md)                       | What agents and people read: invisible text, names         | accepted                        | hardens #4           |
| [0024](0024-styling-boundaries-callouts-export.md)                | Styling, boundaries, callouts, and export                  | accepted                        | touches #1           |
| [0025](0025-word-excel-and-an-interactive-web-page.md)            | Word, Excel, and the map as an interactive web page        | accepted                        | —                    |
| [0026](0026-suggest-mode.md)                                      | Suggest mode: proposals a person accepts                   | accepted                        | #1, #4               |
| [0027](0027-mirrors-of-github-and-linear.md)                      | Mirrors of GitHub and Linear                               | accepted                        | —                    |
| [0028](0028-roll-ups-filters-and-views.md)                        | Roll-ups, filters and saved views                          | accepted                        | #1                   |
| [0029](0029-the-product-is-mapora.md)                             | The product is Mapora                                      | accepted                        | #1, #4               |
| [0030](0030-the-desktop-app-ships-through-the-microsoft-store.md) | The desktop app ships through the Microsoft Store          | accepted                        | —                    |
| [0031](0031-time-fields.md)                                       | Time fields                                                | accepted                        | #1                   |
| [0032](0032-direct-agent-writes-need-the-persons-say.md)          | An agent writes directly only where its person allowed     | accepted, amended by 0033, 0034 | #4                   |
| [0033](0033-the-map-decides-and-the-app-holds-the-switch.md)      | The map decides how agents' changes land; the app's switch | accepted                        | #4                   |
| [0034](0034-a-server-waits-for-a-map-and-makes-one-when-asked.md) | A server waits for a map, and makes one when asked         | accepted                        | #4                   |
| [0035](0035-topics-name-the-files-they-were-written-from.md)      | Topics name the files they were written from               | accepted                        | #1, #4               |
| [0036](0036-direct-changes-are-recorded-to-review-and-undo.md)    | Direct changes are recorded, to review and undo            | accepted                        | #1, #4               |
| [0037](0037-agents-read-linked-maps-the-person-chose.md)          | Agents read the linked maps the person chose               | accepted                        | #4                   |
| [0038](0038-agents-link-to-maps-the-person-lets-them-know-of.md)  | Agents link to the maps the person lets them know of       | accepted                        | #1, #4               |
| [0039](0039-the-source-is-open.md)                                | The source is open                                         | accepted                        | #3                   |
| [0040](0040-the-schema-is-named-by-where-it-is.md)                | The schema is named by where it is                         | accepted, amends 0029           | #1                   |
| [0041](0041-the-web-app-opens-from-a-link.md)                     | The web app opens from a link                              | accepted                        | —                    |
| [0042](0042-the-command-line-is-on-npm.md)                        | The command line is a package on npm                       | accepted                        | —                    |

## Still undecided

All four one-way doors now have ADRs, and ADR-0002 has been confirmed by
measurement rather than left pending. What remains open inside them is listed in
each — notably the agent tool shapes, which are two-way doors and get designed
in M2 against the real agent loop.

The product name is no longer a one-way door — see
[ADR-0011](0011-built-for-the-author-first.md). Open questions live in the
[risk register](../10-risk-register.md).
