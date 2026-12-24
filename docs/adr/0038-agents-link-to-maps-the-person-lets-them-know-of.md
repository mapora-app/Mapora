# ADR-0038 — Agents link to the maps the person lets them know of

**Status:** accepted · **Date:** 2026-12-23 · **One-way doors #1 (the format)
and #4 (the agent API)** · builds on [ADR-0019](0019-links-between-maps.md),
[ADR-0026](0026-suggest-mode.md) and
[ADR-0037](0037-agents-read-linked-maps-the-person-chose.md)

## Context

An agent learned of another map only when its own already linked to one, and
could not make a link. An overview of ten projects was ten links I made by
hand. The obvious ways to help it are both wrong: let it search the disk for
maps, or let it write a path.

## Decision

**I keep a list of the maps agents may know of. An agent may link a topic to
a map on it, by the map's id, and to nothing else.**

Three things, each allowed apart from the others:

|               | Who says                                      | What it gives                           |
| ------------- | --------------------------------------------- | --------------------------------------- |
| Know of a map | Me, on the list                               | Its name, and the line I wrote about it |
| Link to it    | The map the agent works on, as for any change | A suggestion, or a change on record     |
| Read it       | Me, map by map (ADR-0037)                     | What is in it                           |

- **The list is made at a keyboard**, with `mapora agents --known-maps
<folder>`. It looks for maps in that folder, only then, and I pick. It does
  not follow links in the file system, and refuses a whole drive or my own
  folder. A program that runs it is refused before anything is looked for.
- **It is one list, for every agent on every map.** The command says so.
- **`list_maps`** gives names, ids and my lines. A map that is moved, replaced
  by another, or swapped for a link to one is not named; only counted.
- **`mapLink`**, on `add_topics` and `update_topic`, takes an id from the list.
  The server works out the relative path. An agent never says where a map is.
- **A map an agent makes joins the list by itself only if I allowed that**,
  once, with `mapora agents --new-maps --allow-known`. It covers what
  `create_map` ([ADR-0034](0034-a-server-waits-for-a-map-and-makes-one-when-asked.md))
  makes from then on: the server adds the map it made a moment ago, and an
  agent cannot name another. `--known-maps` shows which agent made it.
  Emptying the list takes this back as well, or it would fill again.
- **Linking opens nothing.** Otherwise an agent could read any map it knows of
  by linking to it first.
- **Core checks it again**, when a change is proposed, accepted or written: a
  relative path to a `.mapora` folder, and never a web or mail address, which
  could carry what is in a map out of it. A proposal is read from a file that
  anyone may have edited, so what the server checked is not enough.
- The app shows where a link would lead, whole, and what link it would replace.
  Undo puts that one back, my web address included.

The format is 0.11.0: `link` in a proposed change, and in what a direct change
replaced. A map is stamped with it only when it holds one. The list is
`known-maps.json`, beside the others in the profile.

## Consequences

- **A version of the app from before 0.11.0 cannot save a map that holds such
  a change**: it stops rather than drop it, and the map stays as it was. That
  is while it waits, and up to 30 days after it is settled, as long as it is
  on record. Tried with the version before this one. The command says to
  update the app first.
- Core cannot tell whether a link leads to a map on the list: it has no list
  and no disk. A proposal someone else put in a map can name any relative
  path, and I see that path before I accept it.
- A link holds a path, so a map I send to someone tells them how my folders
  are named. That was so for links I made myself.
- With `--allow-known`, a name an agent chose is shown to every other agent
  before I have seen it: at most 80 characters, none of them hidden, in the
  envelope like any text from a map. There is no line about it, since that
  would be one agent's words passed off as mine.
- There is no link to a map on another drive. `list_maps` says which those are.
- There is no switch for the list in the app yet.
- Tools 3.6.0: one tool and one field more.

## Rejected

- **Finding maps for the agent.** The names alone say a good deal about me.
- **A list for each map.** Finer, and one more thing to keep right ten times
  over. What is in a map is still allowed map by map.
- **A path as the argument.** The agent would guess, and a wrong path that
  happens to exist is worse than a refusal.
- **Letting a link open the map it leads to.** See above.
