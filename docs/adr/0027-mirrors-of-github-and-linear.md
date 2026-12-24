# ADR-0027 — Mirrors of GitHub and Linear

**Status:** accepted · **Date:** 2026-11-03 · **Touches no one-way door**

## Context

The author wants to see their GitHub repositories and Linear teams in their
maps, and to keep track of what changes in them. An agent with the services'
connectors and Mapora's tools can already draw a map of them, but each
run is the model's reading of the moment: not repeatable, prone to making a
second copy, and every update would be a proposal to approve. Tracking needs
the same issue to stay the same topic, updated in place.

## Decision

**A mirror is a branch of the map that shows what another system holds**,
brought up to date by `mapora sync` - one more writer on the map's
folder (ADR-0021), so the open app takes a sync in within seconds, as it
takes in an agent's saves.

```
mapora sync <map.mapora> --github owner/repo --linear ENG [--every 5]
```

- **GitHub**: the repository's open issues and those closed in the last
  `--days` (14), under the open milestones that hold them, sub-issues under
  their parent, pull requests under the issue they close (others under "Pull
  requests"), "blocked by" as what a task waits for. Labels and assignees are
  tags; closed is 100% done; "not planned", "draft" and "not merged" are tags.
- **Linear**: a team's unfinished issues and those finished lately, under
  their projects (with the project's dates and progress), sub-issues under
  their parent, "blocks" as what a task waits for - so the Gantt chart draws
  the arrows. Priority 1 to 4 carries over; started is 50% done, finished
  100%; the state's name, the assignee and the cycle are tags.

**The source owns what it shows; the person owns the rest.** A synced
topic's name, type, dates, progress, priority, web link, labels, place and
order come from the source and are set again each sync. Subtopics the person
adds under a synced topic, their own tags and task fields like an estimate
are never touched. An item gone from the source takes its topic with it -
unless the person put something under it, and then it stays, theirs,
unmarked.

**A note is the source's only until the person writes in it.** With
`--notes`, an issue's text goes into its note, and the mark keeps a
fingerprint of what the sync wrote. While the note still matches, a changed
issue updates it; once the person has edited it, it no longer matches, and
the sync leaves it alone from then on. A note the person wrote before
`--notes` was used is never taken. So the issue's text arrives by default,
and the person's own writing is never lost - the trade-off between "notes
are the person's" and "notes show the issue" settled per note, by whether
the person has written in it. Without `--notes`, notes are all the person's.

**`sync` makes a map** when the folder it is given holds none (it must be
named `<name>.mapora`): the central topic named after the folder, random
ids, and the merge state seeded at once, as `import` does, so the app and the
sync join one history (ADR-0021). A mirror can then live in a map of its own
and be linked from another and shown in place (ADR-0019).

**One issue, one topic, everywhere.** A synced topic's `ext` holds
`mapora.mirror` - the source and the item's key - and its id is SHA-256
of both, so syncing twice, or on the laptop and the desktop, updates one
topic rather than making a second. No format change: `ext` is open.

**The planner is pure** (`convert/mirror.ts`): a source - items with keys,
parents, names, dates, labels - and the map in, the edits out. The two
services are each a query and a pure reading of its answer
(`github.ts`, `linear.ts`); the CLI does the fetching. The writing machinery
the agent used - open every writer's merge state, take in others' saves,
save under one's own - is now `SharedMap`, which both use.

**What strangers wrote goes in as text.** Anyone can open an issue on a
public repository. A web link goes in only if it is http or https, a date
only if it is a real day, numbers only in range, names cut to 1,000
characters and notes to 10,000. Issue bodies stay out of notes unless asked
for. Pictures in a note's Markdown are never fetched. Issue text in notes is
what an agent reading that map reads - in the envelope, as data - which is
one more reason a mirror of a repository full of test payloads belongs in a
map of its own, out of the agent's reach unless it is pointed there.

**Credentials stay with the person running it**: GitHub through `gh`'s own
login or `GITHUB_TOKEN`, Linear through `LINEAR_API_KEY`. Neither is written
to the map or the output (ADR-0010), and the sync only reads from either
service.

**The app says what came in.** When it takes in another writer's save, a
notice says who changed what - "GitHub added 1 topic and changed 1 topic; 1
topic was removed." - from the topics' provenance, never from what was
written.

A new mirror is made folded: a repository's hundred issues are one topic
with a count until it is opened.

## Consequences

- Writing back - an edit in the map changing the issue - is not built, and
  is the risky direction: docs/11's effect rules, idempotency keys and
  bindings exist for it.
- What the source owns is overwritten each sync: a synced issue renamed in
  the map is renamed back. Rename it at the source.
- A large repository in a personal map is a lot of topics; a mirror can live
  in a map of its own and be linked and shown in place (ADR-0019).
- **Checked:** the planner in tests - made, nested, labelled, dated, linked,
  waiting; nothing written when nothing is new, keys in any order; the
  person's subtopics, notes, tags and estimate kept; removal, and keeping
  what the person built on; hostile links, dates, numbers and parent loops;
  ids asked once. Both readings against recorded answers, and the CLI
  against a GitHub answering from memory - paging stopped once older,
  finished work outside the window left out, the token sent to GitHub and
  nowhere else. Notes: following the issue while untouched, through several
  edits; the person's once edited; one written before `--notes` never taken.
  Fifteen deliberate breaks, each caught. **A real run** on
  `loro-dev/loro` into a copy of the author's map: 108 items in 7 seconds, a
  second sync writing nothing, empty milestones then dropped and their issues
  moved up; the result valid by invariants and schema. In the browser, the
  app took in a writer updating the mirror while it was open, and said what
  changed.
- **Not checked:** Linear against the real service - there was no API key.
  The query follows Linear's published schema; its filter and relation
  fields are the likeliest to need a fix on the first real run.
