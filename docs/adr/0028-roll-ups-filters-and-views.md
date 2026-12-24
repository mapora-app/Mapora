# ADR-0028 — Roll-ups, filters and saved views

**Status:** accepted · **Date:** 2026-11-03 · **Touches one-way door #1 (the format)**

## Context

Two things a MindManager user reaches for every day, and the last two the
author named as missing before the app can replace it: a parent's progress
worked out from its subtasks, and a map narrowed to some of its topics - one
tag, the overdue ones, what is not done.

Both were designed long before they were built. docs/11 and ADR-0009 make
roll-ups derived: computed at read time into a namespace of their own, never
written over a topic's own values - MindManager's roll-up deletes a parent's
authored due date, a documented complaint. The format has carried a `rollup`
policy per topic since v0. docs/11 also names "roll-up ignores filtering" as
a frustration to design against. And the roadmap left filtered views
undecided on one question: hiding a topic whose subtopics are kept needs a
rule for where they go.

## Decision

**Roll-ups** (`core/rollup.ts`): every topic's subtopics add up to a
progress - the mean of those that have one, a task with none counting as not
started - an earliest start and a latest due, with how many were counted and
how many are done. One pass over the map, into a map of its own; nothing in
the document changes. The `rollup` policy:

- `aggregate` - its value is what its subtopics add up to: the default.
- `leaf` - its own values, its subtopics ignored. Passed down, so `leaf` on a
  branch turns roll-ups off for all of it.
- `exclude` - it and all under it count for nothing above it; within it,
  roll-ups go on. Not passed down: leaving a branch out of a total is not
  turning its own roll-ups off.
- `inherit` or none - as its parent passes down.

**Where a roll-up shows.** On the map, a topic whose subtopics add up to some
progress draws that, in a bar outlined and lighter than one set by hand. The
map view builds what it draws in three steps - the map with proposals and
linked maps in, then what the filter leaves, then roll-ups put where progress
is drawn - and only the last is laid out and drawn. Copying reads the first,
so a rolled-up figure is never pasted, saved or merged as if typed. The
panel shows both: "100% rolled up - 1 of 1 subtopic done - its own: 50%",
and a choice of how the topic takes part. The Gantt chart and the Excel and
Word exports read rolled-up progress for a parent's bar. `get_topic` hands
an agent the roll-up beside the topic, read only - never one of its fields.

**Filters** (`core/filter.ts`): by tag, marker, type, priority, progress (not
done, done) and due date (overdue, this week). Any value within a kind, every
kind named. Progress and due dates are the ones the map shows - rolled up
where nobody set any - so "not done" finds a project whose tasks are not all
done. What is shown is each match **and the way to it** from the central
topic, so nothing is ever re-parented - the rule the roadmap left open - and,
asked for, everything under a match. A filter changes nothing in the map. A
topic made while it is on stays in view, as does one gone to on purpose and
the selection: a new topic never vanishes under the hand that made it.

**Roll-ups can follow the filter**: with "roll-ups count only what is shown",
a parent's figure counts only the topics the filter shows - docs/11's
`rollup(scope: visible)`, so the two compose instead of disagreeing.

**Saved views** (format 0.7.0): `views`, by id, each a name, a filter and
whether roll-ups follow it. Kept in the map, so they travel with it to every
device and merge one entry per view, like tag definitions; saving and
deleting one is an edit like any other, one Ctrl+Z. A view holds only what a
filter can - checked whenever one is defined.

**The filter bar**: Ctrl+Shift+F or Filter in the toolbar, over the map's top
left. Chips for each kind, built from the map's own tags and markers; the
count shown; Show all; views to choose, save by name and delete. Ctrl+F no
longer takes Ctrl+Shift+F.

## Consequences

- **Format 0.7.0**, additive: `views`. A map without one keeps its version.
- **M2's budget holds**: roll-ups over 10,000 topics take about 6 ms, and a
  filter with them about 7 ms - measured in gate 9. A first version that
  built an object per topic took 16 ms, the whole frame; the engine now works
  over flat arrays.
- Progress is a plain mean; weighting it by estimate or duration is a later
  choice, and the policy is where it would go.
- The rest of docs/11's derived engine - the expression language, completion
  labels, badges - is still to come. Roll-ups were its most asked-for part.
- **Checked:** in tests - each policy, inheritance both ways, levels, dates
  from more than one subtopic, roll-ups counting only what is shown, the
  Gantt rows; filters by every kind, the way to a match, what is under it,
  rolled-up progress and due dates, matches in their own right, topics kept
  in view; views made, written, valid by the schema, undone, refused when
  malformed, and kept from two devices at once through the CRDT; an agent
  reading a roll-up. Thirteen deliberate breaks, each caught. In the browser
  on the author's real map: parents with no progress of their own showing
  bars from their subtasks, the panel's "rolled up" with its own value
  beside it, switching to its own and undoing, a filter for unfinished tasks
  (30 of 56 topics), saving it as a view, Show all, choosing the view again,
  undoing the save, and a topic added while filtered staying in view.
