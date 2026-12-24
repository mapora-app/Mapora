# 00 — Product brief

## Who this is for

**Me, first.** Mapora is the mind mapping and planning tool I actually want:
open, local-first, and built so that my agents and I work on the same map.

Every month I use it is a return, whoever else does. See
[ADR-0011](adr/0011-built-for-the-author-first.md).

That decides nearly every scoping question below. When in doubt: does
this make _my_ daily work better? If not, it waits.

## Why build rather than buy

| Option                  | Why it doesn't work                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------- |
| **MindManager**         | Closed, priced per user per year, with agents added on rather than built in           |
| **XMind / MindMeister** | Closed, cloud-first, no agent story, no real planning features                        |
| **Freeplane**           | Open, but lacks Gantt, task rollups, typed topics and anything agent-readable         |
| **Miro / Notion**       | Not mind mappers; freeform canvases and docs. No structured tree with task semantics. |
| **Obsidian**            | Right philosophy, wrong shape — text-first, not a map with planning data              |

Nothing in that list lets an agent read and edit a structured map with stable
identity, provenance and permissions. That gap is the whole reason to build.

## What it does

**Views:** left/right map (the default), tree-down, outline and radial are
built, with a Gantt chart and filtered views beside them.
A view is just a layout function, so each one inherits culling, hit testing and
selection unchanged.

**Semantics:** typed topics (task, decision, question, risk, idea, reference),
task fields, labelled relations, tags, a per-map marker legend, formulas,
completion labels and rollups.

**Interop:** `.mmap` import, plus `.xmind`, Freeplane `.mm`, OPML, draw.io and
Markdown.

**Agents:** MCP and CLI over a semantic toolset, with provenance, per-agent
permissions and suggest mode.

**Automation:** derived rules for labels, rollups and formatting; effect rules
that can run agents, under human authorisation.

## The agent-native thesis

This is the part that doesn't exist anywhere else, and all three pieces are
data-model decisions rather than features that can be bolted on later:

1. **Stable identity on every topic**, so my edit and an agent's edit merge
   cleanly — each change points at a topic, not a line number.
2. **Meaning stored as data, not styling.** A red flag is invisible to an agent;
   `type=risk` with a legend is not. Agents never write coordinates — they write
   structure and meaning, and the layout engine places it, so an agent _cannot_
   produce a messy map.
3. **One live document.** Me dragging a branch and an agent calling `move` are
   the same kind of event, with the agent carrying a name and provenance.

Implication: the CRDT lands in **M1**. Not for team collaboration — for _me plus
an agent_, which is genuinely two concurrent writers, and for my laptop and
desktop agreeing with each other. Retrofitting it later is a rewrite.

## What I am deliberately not doing

The list that stops decisions being re-litigated at 1am. Most of it was in the
plan until [ADR-0011](adr/0011-built-for-the-author-first.md).

| Not doing                                  | Why                                                             |
| ------------------------------------------ | --------------------------------------------------------------- |
| SSO, org admin, team dashboards            | Machinery for organisations; one user                           |
| Org-level agent policy, approval workflows | Same                                                            |
| Hosted sync server, leader election        | Nothing here needs a server                                     |
| macOS and Linux builds                     | Windows first; port when someone asks                           |
| CLA bot, trademark registration            | Wait until outside contributions are taken                      |
| Mobile apps                                | Not planned                                                     |
| Presentation / slide mode                  | Not planned                                                     |
| Whiteboard / freeform canvas               | That's Excalidraw's job                                         |
| Plugin ecosystem                           | Only if other people actually show up                           |
| Real-time multi-human collaboration        | The model supports it from M1; the server can wait indefinitely |
| My own LLM hosting                         | Bring my own keys                                               |

## Success criteria

1. **M1:** a real `.mmap` of mine opens, edits, saves and exports without loss.
2. **M2:** an agent builds a map from a transcript, I restructure it by hand, and
   the agent picks up exactly that diff.
3. **M3 — the goal:** it replaces MindManager for my own daily work.

All three are entirely within my control. That is the point.
