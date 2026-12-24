# ADR-0042 — The command line is a package on npm

**Status:** accepted · **Date:** 2026-12-24 · **Touches no one-way door**

## Context

Letting an agent into a map took a copy of the source, pnpm, and a path to a
TypeScript file in the agent's settings. Node does not run TypeScript from
`node_modules`, so the source could not simply be published.

The program runs beside an agent, in whatever project the person has open, and can
write to their maps. How it gets onto a computer matters as much as what it does.

## Decision

**`apps/cli` is published to npm as `mapora`, built into one file.**

- **It brings nothing with it**: no dependencies and no install scripts. What it
  uses is built in, with the licences in `THIRD-PARTY-NOTICES.md`, and the build
  fails if anything was left out. Loro's WebAssembly is a file beside it. Not
  minified, so it can be read.
- **People are told to install it, not to run it with `npx`.** `npx mapora` runs a
  program called `mapora` from the project's own `node_modules` if there is one:
  tried, and a planted one ran. An agent's server starts in projects other people
  wrote. An installed command is looked for on the PATH, and it changes only
  when its person updates it.
- **The lines it prints for a person to copy start the program they have**
  (`program.ts`): the source, the installed command, or `npx` where that was used.
- **Published by hand** from the Actions tab, only from `main`. The file is made
  once, installed and used on Windows, macOS and Linux, on the oldest Node it
  allows and the one it is developed on, and that same file is what npm gets.
- **No npm token is kept anywhere.** npm trusts this repository's workflow
  directly. The job that may publish runs none of our code.

## Consequences

- npm needs a package to exist before it can trust a workflow with it, so the first
  version was published by its owner, from the file the workflow tested. The trust
  is set up when the next version is ready: npm drops it if nothing is published
  that way within two days.
- The version is in `apps/cli/package.json`, and npm refuses one it has already.
- **Whoever can publish can change what runs on people's computers**, when they
  update: this repository's owner, the owner of the npm account, GitHub and npm.
- The CLI's tests run its source. `scripts/try-package.mjs` is what checks the
  package, on every push and before publishing.
