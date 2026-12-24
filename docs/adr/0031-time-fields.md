# ADR-0031 — Time fields

**Status:** accepted · **Date:** 2026-11-08 · **One-way door #1 (the format)**

## Context

The author wanted to track time: so many hours a day or a week on a topic,
logged as it happens and summed up the tree. Fields already did half of
it. A habit is the days something was done against a goal of so many a
period, with a streak derived from the days ([02](../02-document-model.md)).
Time is the same shape with minutes in place of ticks.

Two things had to hold. Time logged on two devices on the same day, or by
the person and an agent at once, must add up and never overwrite. And
nothing computed from the log - a week's total, a goal met, a streak, a
branch's sum - may be stored, which is the rule since docs/11.

## Decision

**A third kind of field, `time`**, defined per map like counters and habits
(format 0.8.0):

- **The definition** says the goal as `minutes` a `per` - 300 a week is
  five hours. Without `minutes` there is no goal, only a total. Without
  `per` it counts by the week: a time goal is far more often weekly than
  daily, while a habit's default of once a day is 0.2.0's.
- **The value** is whole minutes by day, `{ "2026-11-08": 45 }`, each above
  0, plus `running`, the instant its timer started, while it runs.
- **Days, not entries.** Each day keeps one total, not a list of sessions.
  A day's total is what the goals and the roll-ups need. Correcting a day is
  then one number, and in the CRDT each day is a counter, so two devices
  adding half an hour each come back to an hour. A correction is written as
  the change it makes. As with habit ticks, a day is in a set, so clearing
  a day on one device beats adding to it on another. Two corrections
  downwards at once can take a day below 0. It is then not shown, and the
  next write takes it out.
- **The timer is in the map**, last writer wins. It survives closing the
  app, shows on another device, and an agent sees it. Stopping asks how
  long, filled in from the timer, so a timer left running is corrected
  before it is logged. Stopping and logging are one step and one undo.
- **Roll-ups add time up**: the minutes logged in a window - this week, in
  the app - by a topic and everything under it. It is a sum, not a mean,
  and the topic's own time is included, because "time on this branch" is
  what a parent's figure is asked for. It follows the `rollup` policies and
  a filter's `counts`, as progress does.
- **Drawn as chips**: "Spanish 3h20/5h wk", green once the goal is reached,
  a dot while it times. A branch with time under it gets "Σ 7h20 wk". That
  chip is a field of the drawn map only, under an id no map can define
  (`~time`), so it is never saved, copied or merged.
- **A filter on time**: `behind` (a time field short of its goal so far
  this period) and `running`. A saved view using it stamps 0.8.0.
- **Agents read it** in `get_topic`: each time field's period total, goal,
  streak and timer, by field id, and the time rolled up this week. It is
  derived and read only, and the tools go to 2.1.0. Agents cannot log
  time yet.

## Consequences

- A document defining a time field is stamped 0.8.0. A tool that checks
  against the 0.7.0 schema refuses it, since it does not know the kind. No
  older reader is in use.
- Changing a goal changes only how the log is summed: the minutes stay.
- A period's total depends on "today", which is the viewer's, as a habit's
  streak is. A week is Monday to Sunday everywhere.
- Not done: logging from an agent (it needs a write tool, and a thought on
  whether a suggesting agent proposes minutes); time in the Word and Excel
  exports; a period other than this week for the branch totals.
