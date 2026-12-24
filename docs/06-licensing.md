# 06 — Licensing

**One-way door #3.** Licence and copyright cannot be undone retroactively.

Everything here is cheap: a choice of licence files and one review rule. The
_machinery_ — a CLA bot, trademark registration — is deferred by
[ADR-0011](adr/0011-built-for-the-author-first.md) until outside contributions
are taken.

## The split

| Scope                                                                                | Licence        | Why                                                                                 |
| ------------------------------------------------------------------------------------ | -------------- | ----------------------------------------------------------------------------------- |
| `schema`, `core`, `layout`, `convert`, `persist`, `crdt`, `sdk`, `agent`, `apps/cli` | **Apache-2.0** | The interop surface. Anyone can read, lay out, convert and render a `.mapora` file. |
| `render`, `ui`, `apps/desktop`, `apps/web`, `apps/dev`                               | **AGPL-3.0**   | The application. Nobody hosts my editor as a closed service.                        |

Everything outside a package — the docs, the scripts, the workflows — is
Apache-2.0. The full texts are in [LICENSES](../LICENSES), and each package
carries its own `LICENSE`.

### Why `layout` and `persist` are Apache, not AGPL

Non-obvious, and it came from treating the licence graph as a dependency graph.
draw.io export needs coordinates, so `convert` needs `layout` — and an Apache
package can't depend on an AGPL one. The same argument puts `persist` on the
Apache side, because the Apache CLI must read and write the container.

The consequence is better than the constraint required: **anyone can read, lay
out and render a `.mapora` identically to me using only Apache-licensed code** —
including future-me, if I abandon this and want my maps back out.

## What this keeps open

- **Licensing choices.** The copyright is in one place, so the code can also be
  offered under other terms. What is already released stays under the licence
  it was released with.
- **Format adoption.** Apache on the format and importers is what makes the
  format worth anyone else adopting.

**The trade, stated plainly:** someone could build a closed editor on the Apache
engine. They'd have to write the renderer, the UI and the whole application —
the expensive part — and still couldn't host mine. For a personal tool this is
an almost entirely theoretical cost, and it buys real option value.

## Outside contributions

**No outside contribution gets merged without a contributor licence agreement
(CLA)**, not even a one-line typo fix, because the policy cannot be applied
retroactively. There is no agreement to sign yet, so for now outside code is not
taken at all: see [CONTRIBUTING](../CONTRIBUTING.md).

## Dependency licence policy

Machine-enforced by gate 1 ([08](08-quality-gates.md)):

| Target package licence | Permitted dependency licences                 |
| ---------------------- | --------------------------------------------- |
| Apache-2.0             | MIT, Apache-2.0, BSD-2/3, ISC, Unlicense, CC0 |
| AGPL-3.0               | the above, plus LGPL, GPL, AGPL, MPL          |

A new dependency wants an ADR ([ADR-0001](adr/0001-record-architecture-decisions.md)).
Deliberate friction: unconsidered dependency sprawl is how AI-assisted projects
acquire licence problems and supply-chain surface at the same time.

## Legal hygiene for the importers

Reading a competitor's format, so worth doing cleanly even for personal use:

- **Interoperability only.** The purpose is reading my own files into my own
  format — the interoperability purpose EU Software Directive Art. 6
  contemplates. Documented here so the intent is on the record.
- **Don't redistribute Mindjet/Corel XSDs.** `.mmap` archives appear to carry
  their own schemas. Useful to _read_ when writing a parser; never committed,
  never vendored. I write my own parser and document the structure in my own
  words.
- **No competitor code.** Not from MindManager, not from a decompiler, not copied
  from a GPL project into an Apache package. Gate 1 catches the last one; the
  others are a hard rule.
- **Corpus provenance** — see [PROVENANCE.md](corpus/PROVENANCE.md).

> Not legal advice.
