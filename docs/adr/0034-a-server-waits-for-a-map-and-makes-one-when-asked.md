# ADR-0034 — A server waits for a project's map, and makes one when asked

**Status:** accepted · **Date:** 2026-12-22 · **One-way door #4 (the agent API)** ·
amends [ADR-0012](0012-agent-api-contract.md) rule 8 and
[ADR-0032](0032-direct-agent-writes-need-the-persons-say.md)

## Context

One registration of `mapora mcp`, with no map named, serves each project's
own map. In a project with none it stopped at the start. The client showed a
failed server, and a map made a minute later needed a new session to be
seen, since a client starts its servers once.

Making the map was a command, and letting agents write to it directly was a
second one, at a keyboard, for each map. What the person wants to say is
"make a map for this project, and write to it directly", once, to the agent.

## Decision

**With no map named, the server runs whether there is a map or not.** It
offers the same tools either way. Until there is a map each answers "no map
yet", as an error, and each call looks again. A map made meanwhile - in the
app, by `mapora new`, by the agent - is served from the next call.

- The tool list is decided at the start and never changes. The protocol can
  announce a changed list, but this does not rely on a client listening.
- Once open, a map is the one until the server stops. Revs, undo and waiting
  proposals are about that map.
- A map is not opened before its first save is whole (`meta.json`, put in
  place last). Opening one earlier takes the save for one that died, and
  recovery clears its files away from under the program saving it.
- Two maps are still never chosen between, and a link is still not followed.
  Both are now said by the tools instead of ending the server.

**`create_map` makes the project's map.** It is offered only where the
project had none at the start, and never to an agent that only reads. It
works only while there is none, in the project folder or its `docs` folder
and nowhere else: a name that is not a plain folder name is refused, and so
are a linked `docs`, a whole drive and the person's own profile folder. The
description says to use it only when the person asks. The server itself never
makes a map unasked.

**A new map may start with direct writes, if the person allowed that once.**
`mapora agents --new-maps --allow-direct` takes the typed word at a terminal,
as for one map. After that `create_map` with `direct: true`, or `mapora new
--direct`, adds the new map to the list of maps agents may change directly:
an entry like any other, which the app's switch shows and turns off.

- Mapora cannot check that the person asked for it: the agent says so. What
  bounds a wrong or misled agent is what the permission covers, which is only
  a map made in that same call, empty and with a new id. No map that exists,
  no copy and no import gets direct writes this way.
- Without the permission the map is still made. Agents suggest on it, and
  the answer gives the person the commands.
- An agent started with `--suggest` cannot ask for it.
- It is kept in `new-maps.json`, beside the list rather than in it. The
  desktop app writes the list whole, and one built before this would drop a
  field it does not know.

Tools 3.2.0: one tool more, nothing changed in shape.

## Alternatives

- **Take the agent's word, with no permission.** Then the line ADR-0032 drew
  would hold only for maps an agent did not make, with nobody having agreed.
- **Ask in a window for each new map.** Stricter, but it interrupts every
  time, and the terminal and the app would each need one.
- **Exit, and have the person reconnect.** What it did before.

## Consequences

- The tools' descriptions are in the agent's context in every project, with
  a map or without.
- An agent can say `direct: true` when the person did not. The result says
  so, and the switch turns it off.
- **Checked in tests:** waiting, and picking up a map made meanwhile; a half
  saved map left alone; direct writes only with both the permission and the
  request; none for a map already there; names and folders that would lead
  out of the project. Six of these safeguards were broken on purpose, and a
  test failed for each. That two _processes_ cannot make the same map at once
  rests on `mkdir`, and is not tested.
- **Not checked:** which folder Codex and Claude Code start the server in. If
  it is not the project, the tools' answer names the folder they looked in.
- **Not built:** the desktop app does not show or change the permission for
  new maps. It is the command line's for now.
