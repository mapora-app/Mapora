# ADR-0032 — An agent writes to a map directly only where its person allowed it

**Status:** accepted, amended by [ADR-0033](0033-the-map-decides-and-the-app-holds-the-switch.md) and [ADR-0034](0034-a-server-waits-for-a-map-and-makes-one-when-asked.md) · **Date:** 2026-11-17 · **One-way door #4 (the agent API)**

> Since ADR-0033: a server started with no level follows the map (direct
> where allowed, suggesting elsewhere); the desktop app's Suggestions pane
> holds the switch; and the list is at `%USERPROFILE%\.mapora\agents.json`.

## Context

Since ADR-0021 an agent's level - read, suggest (ADR-0026) or write - has
been whatever `mapora mcp` was started with, and started with nothing it
wrote. "The person starting it decides" (ADR-0012) was the whole control,
and it assumed the one starting it was the person.

It need not be. On 2026-11-16 an agent with a shell, asked to add a few
tasks to a map and told nothing about Mapora, found the command, started the
server itself with no level, and wrote twelve topics straight into the map.
It got round nothing: writing was the default. Suggest mode held only for an
agent the person had launched that way, or one following instructions that
said to.

Three questions decided the shape:

- **What an agent gets when nothing is said.** The most it can, or the least
  that is still useful.
- **Who may say more.** Whoever starts the server, or the person - who are no
  longer the same.
- **Where the person's say is kept.** In the map, it would arrive with any
  map someone sent: docs/05 already rules that nothing written in a map can
  grant a capability, and that a binding is made out-of-band and never
  travels inside a document. Set from the app, it could only be in the map:
  the web app can write nowhere else. That leaves the person's own profile.

## Decision

**An agent suggests unless more is asked for.** `mapora mcp <map> --agent
<name>` with no level is suggest mode. `--read-only` and `--suggest` are for
whoever starts the server to choose, as before.

**Writing directly is asked for by name, and takes the person's allowance
for that map.** `--direct` is refused when the server starts unless the map
is one the person allowed, with a message that says how the person allows
it and that an agent must not. The allowance is looked up again before
every write, so taking it back stops an agent that is already running:
`refused: not-allowed`, nothing written.

**The allowance is a list in the person's profile** -
`%USERPROFILE%\AppData\Roaming\Mapora\agents.json` (`~/.config/mapora/` off
Windows): `{ version: 1, direct: [{ map, id, since }] }`. An entry names the
map's folder as the file system names it AND the id of the map in it. So:

- a map that arrives from somewhere else allows nothing, whatever is in it;
- a copy of an allowed map, somewhere else, is not allowed;
- a different map put at an allowed path is not allowed;
- a map that is moved or renamed has to be allowed again. A change of case
  only, on Windows, is the same folder.

The profile is found from the operating system's record of the user, not
from the environment: a variable is the one thing any program can set for
the one it starts.

**`mapora agents <map>`** says what agents may do to a map.
`--allow-direct` adds it to the list, and only for a person at a terminal:
it says what allowing means, asks for the word `allow` to be typed, and
refuses outright when its input or output is not a terminal - which is how
every program, an agent included, would run it. `--suggest-only` takes the
map off the list, for anyone: saying no needs nobody's permission.

**A list that cannot be read allows nothing**, and is not written over.

**In the engine, not only the command line.** `AgentIdentity` gains
`mayWriteDirectly`, asked of whoever started the workspace before every
direct write - the tools, undoing a session included. Without one a writing
agent is refused; anything but a plain `true`, a check that throws included,
is a no. It is asked before the idempotency key is looked at: a write made
earlier is not replayed as done once the person has said no, and one refused
is welcome later. A suggesting or reading agent is never asked. Tools 3.0.0:
breaking for anything that relied on writing by default.

**Not per agent.** An agent's name is whatever the server was started with,
so "claude may, others may not" would promise more than it checks.

## What this is not

It is not a wall, and should not be described as one. An agent with a shell
runs as the person. It can edit the list, the map's files or Mapora's code,
or call the library below the command line, exactly as the person can.
Nothing kept in the same account can stop that - a signed or encrypted list
would be signed and read by that same account.

What changed is what it takes. Before, an agent wrote directly by leaving a
flag out. Now no flag, tool or default gives it that. Every way left is an
act outside what Mapora offers, that the refusals name as the person's
decision and tell an agent not to look for - so an agent that takes one has
not misread a default.

And the person can see it: every change carries the name of the agent that
made it, and the open app says what arrived from whom ("Claude added 12
topics", ADR-0027).

A wall needs the agent to be someone else: run under another account, or in
a sandbox that cannot write to the map's folder or the profile. That is the
person's arrangement of their machine, and the only thing that would make
suggest mode binding on an agent that does not want to be bound.

Two smaller ones. A pseudo-terminal would pass for a keyboard. And
`mapora sync` still writes directly: it is not an agent's tool, and it
writes only the branches it mirrors.

## Consequences

- **The default changed.** A server registered with no level now suggests.
  The author's own is registered with `--suggest` and is unaffected.
- `mapora mcp` says on stderr what it was started as: suggesting, read only,
  or writing directly as allowed.
- The app has no switch for this, on purpose: the web app could only keep
  one inside the map. The desktop app could read and show the list.
- **Checked:** in tests - the engine (the default is no; every way of
  writing; asked before each write and before the key; anything but `true`;
  a suggesting agent not asked), the list (folder and map; a copy; another
  map at the path; any spelling of the path; one taken back; a broken list),
  starting an agent (refused, allowed, stopped mid-run), the command
  (what it shows; a program refused; the typed word; any other answer; taken
  back), and the real command line run as a program would run it (no level
  suggests and the map is unchanged; `--direct` refused with the map
  untouched; `--allow-direct` refused). Seventeen deliberate breaks of these
  properties, each caught. The tests keep a list of their own: the one in
  the profile is read by the command-line tests and never written.
- **Not built:** the typed confirmation has only been run with a stand-in
  for the keyboard, never by a person at a terminal; a command that lists
  every allowed map (the file is short and readable); an allowance that
  expires; showing in the app whether the open map is allowed.
