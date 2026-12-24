# ADR-0035 — Topics name the files they were written from

**Status:** accepted · **Date:** 2026-12-22 · **One-way doors #1 (the format)
and #4 (the agent API)** · extends
[ADR-0026](0026-suggest-mode.md)'s list of what a proposal may hold

## Context

I use maps to document projects, and agents write most of them. Nothing said
which part of a map came from which part of a project. So "bring the map up
to date" meant reading everything again, and a topic that had gone wrong
looked like every other. Agents had no search either: to see whether a topic
existed they read the outline, and in a large map missed it and made a second.

## Decision

**A topic has `sources`** (format 0.9.0): files of the project, each with a
path from the project's folder, the SHA-256 of what it held when the topic
was last checked against it, and when that was.

- **Whether a file changed is derived, never stored.** `check_sources` and
  `mapora check` read the files and compare. A stored "stale" flag would
  itself go stale.
- **A hash, not a commit.** A commit needs a repository and committed work,
  and changes for reasons that have nothing to do with the file. A hash is
  right in a folder without git, with uncommitted changes, after a rebase and
  in another clone. CRLF is read as LF, since git writes the same file either
  way depending on the machine. What it gives up is "show me what changed since":
  `checkedAt` narrows that down for `git log`.
- **The server reads and hashes; the agent gives paths and nothing else.** An
  agent cannot record a state it made up. It can still say it checked a topic
  without reading the file. No format prevents that; the tool says not to.
- **Checking is an edit like any other.** `update_topic` with `sources` alone
  records that the topic still holds. It is suggested or written directly by
  the same rule as the rest, and an edit that does not mention sources does
  not count as a check.
- **`search`** finds topics by every word of a query in names, notes, tags and
  source paths, best first, so a file's path finds the topics about it. It
  folds case and accents as the app's Find does, by the same function.

## What a source may be

A map can come from anyone, and its paths make a program on my machine open
files. So:

- The path is held to a plain one inside the project, by the schema, by the
  invariants and again before reading: no root, drive, `..`, backslash or
  stream.
- Links on disk are followed first, and the real place has to be inside the
  project too. A cloned repository can hold a link to anywhere.
- `.env`, key files, `.git` and maps are refused. A hash of a short secret,
  in a map I might share, is a way to guess it.
- Contents never leave the function that hashes them. The tools say
  unchanged, changed, missing or refused, and nothing else.
- The project is worked out from where the map is: the repository it is in,
  or else its folder (over `docs`, the one that holds that). Never a drive or
  the person's own folder.
- `packages/agent` still has no file system. It is handed something that
  answers for one path at a time; the command line provides it.
- A shared web page carries no sources. They name files in my projects.

A file swapped for a link between the check and the read is not caught.
Whoever can do that to the project can already read what I can, and would
learn whether a hash matched.

## Consequences

- **A version of the app from before 0.9.0 cannot save a map while sources
  are waiting in a suggestion**: it does not know the key and stops rather
  than drop it. With sources already in the map it saves, and they survive in
  the merge state. Tried with the version before this one. Update every
  copy of the app before agents start recording sources.
- The app shows a topic's sources and when each was checked, and can take one
  off. It does not say whether one changed: it can see the map's folder and
  not the project.
- A changed file means "look", not "wrong". A topic that names a large file
  will be listed often. Naming the few files a topic is really about is the
  writer's judgement.
- Renaming a file shows as missing. Nothing follows it.
- Tools 3.3.0: two tools and one field more, nothing changed in shape.

## Rejected

- **Links to the code as `link`.** A link is something the app opens, held to
  maps and the web (ADR-0019). A source is a name to compare, and opening
  whatever a map names is what that rule is there to stop.
- **Line ranges and symbol names.** More exact, and wrong after the first edit
  above them. They would need a parser per language.
- **Watching the files.** A project changes all day; what is wanted is an
  answer when someone asks.
