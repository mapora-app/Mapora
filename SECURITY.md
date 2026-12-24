# Security

## Reporting a problem

Please do not open a public issue. Use **Report a vulnerability** under this
repository's **Security** tab: only the maintainer sees it. Say what you did,
what happened, and which commit you were on. A map or a script that shows it
helps most.

There is no release yet, so fixes go to `main` only.

## What counts

Mapora lets agents work on maps that people edit, so these matter most:

- text in a map that an agent is made to take as instructions, by getting out
  of the envelope Mapora puts around map content
- an agent changing a map directly, reading a linked map or learning of another
  map where the person did not allow it
- an agent settling a suggestion, which only a person may do
- a map, `.mmap` file or synced issue that runs code, reaches files outside its
  own folder, or sends anything anywhere when opened
- the web app loading or sending anything beyond its own files
- the npm package running or installing anything beyond itself
- a change that is not attributed to who made it, or text hidden from the person
- losing or corrupting a saved map

## What is known

**An agent that runs as you can do what you can.** Permissions bind an agent
that works through Mapora's server. One with a shell under your account could
edit your files, or the list of permissions, without it. To hold back an agent
you do not trust, run it under another account or in a sandbox. See
[R14](docs/10-risk-register.md).

The design is in [the agent interface](docs/05-agent-interface.md), with
[what agents and people read](docs/adr/0023-what-agents-and-people-read.md) and
[direct writes](docs/adr/0032-direct-agent-writes-need-the-persons-say.md).
