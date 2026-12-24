# ADR-0037 — Agents read the linked maps the person chose

**Status:** accepted · **Date:** 2026-12-23 · **One-way door #4 (the agent
API)** · builds on [ADR-0019](0019-links-between-maps.md) and
[ADR-0032](0032-direct-agent-writes-need-the-persons-say.md)

## Context

Each project has its own map, and an overview map links to them. A person
follows the links in the app. An agent saw `link=shop/docs/Shop.mapora` and
could go no further, so work that touched two projects had half the picture.
The only way round was one more server for every map.

## Decision

**An agent reads the maps its own map links to, those they link to, and so
on - only where the person allowed it, and it writes to none of them.**

- `linked_maps` lists them: what each is called, its id, which topic links to
  it, and which are closed. `get_outline`, `get_topic` and `search` take that
  id as `map`. `search` with `map: "all"` looks in every one.
- **The person chooses at a keyboard**, with `mapora agents <map>
--allow-linked`. It walks the links, lists every map an agent on this one
  could reach, and takes all of them or some by number. `--no-linked` takes it
  back, and an agent already running notices at its next look.
- **The say is a pair: agents on this map may read that one**, each named by
  folder and id. Agents on another map get nothing from it, and nor does a
  copy, or another map put in an allowed one's place.
- **A link gives no permission.** A map linked later, by anyone, is closed until
  the person runs the command again. The map says where to look, and only the
  person says what may be read.
- **A closed map is the end of that way.** An allowed map reached only through
  it is not reached.
- **Read as it was last saved**, without opening it: no recovery, no writes.
  One that does not pass the schema and the invariants is not read.
- Everything from a linked map is in the same envelope as the agent's own map,
  its name included.

The list is `linked-maps.json`, beside `agents.json` in the profile and not in
it: an older desktop app writes that file whole and would drop it.

## Consequences

- **Text in a linked map reaches agents working on this one.** Whoever can
  write in Shop can try to steer an agent on Overview. The envelope marks it
  as data; the command says so before it asks. That is why no map is open by
  default.
- What an agent read in one map it can write in another. Keeping a private
  map out of the list is the way to keep it out of the others.
- As with direct writing, this is a line and not a wall: an agent with a shell
  can read files as the person can.
- It walks at most 100 maps and 1000 links, and says when there are more.
- `diff_since` and `check_sources` are about the agent's own map only.
- There is no switch for it in the app yet. Agents cannot link a topic to
  another map; a person does that in the app.
- Tools 3.5.0: one tool and one optional argument more. The format is unchanged.

## Rejected

- **Following every link.** Simplest, and a map from someone else could name
  any map near it on the disk and have an agent read it out.
- **One say for each map, whoever asks.** "Agents may read Shop" would open it
  to an agent on any map that links to it, one a stranger made among them.
- **Writing to linked maps.** Which map a change lands in, and by whose leave,
  should not depend on an argument. An agent that works on two maps is given
  two servers.
- **One index over all maps.** Faster to search, and one more copy of
  everything to keep right and to keep private.
