#!/usr/bin/env node
/**
 * The Mapora CLI.
 *
 * Apache-2.0 and interop-only: it reaches for `convert`, `core`, `persist` and
 * `schema`, never the renderer, which is what keeps a conversion tool usable by
 * anyone regardless of how the app is licensed.
 *
 * Two gates enforce that, on different evidence: `gate:licences` checks what
 * this package DECLARES, and `gate:boundaries` checks what it actually IMPORTS.
 * Both were needed - this comment previously claimed gate 1 enforced it while
 * `depcruise` was only cruising `packages/`, so an `@mapora/render` import
 * planted here passed both. Proven to bite now, in both directions.
 *
 * `roundtrip` is the one that matters. M1's walking skeleton is defined as
 * "open a real .mmap, edit a topic, save, reopen identically", and until this
 * existed every piece of that sentence was built and none of them had been run
 * in sequence on a real file.
 *
 * No argument-parsing dependency: `node:util`'s `parseArgs` is built in, and a
 * dependency would have needed an ADR for no benefit.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { basename, dirname, join, resolve } from 'node:path';
import { describeFidelity, importMmap } from '@mapora/convert';
import {
  apply,
  revealInvisible,
  serialiseDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type TopicId,
} from '@mapora/core';
import {
  SharedMap,
  checkSources,
  type AgentLevel,
  type AgentWorkspace,
} from '@mapora/agent';
import { openContainer, peekContainer } from '@mapora/persist';
import { NodeFileStore } from '@mapora/persist/node';
import {
  agentsCommand,
  newMapsCommand,
  openForAgent,
  startDirect,
  type AgentsDeps,
  type CommandLine,
} from './agents.ts';
import { findMap } from './find-map.ts';
import { profileGrantsFile, readKnownMaps } from './grants.ts';
import {
  chooseKnownMaps,
  forgetMaps,
  newMapsKnownCommand,
  showKnownMaps,
} from './known-maps.ts';
import { linkedCommand } from './linked-maps.ts';
import { check, makeMap, saveAndVerify } from './make-map.ts';
import { serveStdio, serving } from './mcp.ts';
import { projectFiles, projectOf } from './project-files.ts';
import { VERSION, programLine } from './program.ts';
import { ProjectMap } from './project-map.ts';
import { syncOnce } from './sync.ts';

const USAGE = `mapora - mind maps you can read with a JSON parser

  mapora new       <map.mapora> [--direct]    make an empty map, named after its folder
  mapora fidelity  <map.mmap>                 what an import would carry across
  mapora import    <map.mmap> [--out <dir>]   import, save, and verify the save
  mapora roundtrip <map.mmap> [--out <dir>]   import, EDIT, save, reopen, verify
  mapora validate  <map.mapora>              invariants and schema
  mapora check     <map.mapora>              topics whose source files changed since they were
                                                  last checked - and a failing exit code if any did
  mapora mcp       [<map.mapora>] --agent <name> [--suggest | --direct | --read-only] [--writes-per-minute <n>]
                                                  serve the map to an agent over MCP (stdio) - with
                                                  no map named, the one in the folder it starts in,
                                                  or in that folder's docs folder. None there yet:
                                                  it waits for one, and can make one when you ask
  mapora agents    <map.mapora> [--allow-direct | --suggest-only]
                                                  what agents may do to the map - and your say over it
  mapora agents    <map.mapora> [--allow-linked | --no-linked]
                                                  which of the maps it links to an agent on it may read
  mapora agents    --known-maps [<folder>] | --forget-maps
                                                  which maps agents may know of and link topics to,
                                                  chosen from those in a folder
  mapora agents    --new-maps [--allow-direct | --suggest-only]
                                                  whether a map an agent makes may start with direct
                                                  writes, when you ask the agent for that
  mapora agents    --new-maps [--allow-known | --no-known]
                                                  whether a map an agent makes joins the maps
                                                  agents know of
  mapora sync      <map.mapora> [--github <owner/repo>]... [--linear <TEAM>]...
                       [--days <n>] [--notes] [--under <topic id>] [--every <minutes>]
                                                  mirror GitHub repositories and Linear teams into the map
                                                  (a new map, if there is none at that path yet)

Options
  --out <dir>   where to write the container (default: alongside the input)
  --agent <n>   mcp: the agent's name - every change it makes is stamped agent:<n>
                (no level: the map decides - the agent changes it directly if you allowed
                that for this map, in the app or with mapora agents, and suggests otherwise)
  --suggest     mcp: the agent's changes are always proposals, for you to accept or reject in
                the app, whatever you allowed for the map
  --direct      mcp: the agent changes the map straight away, and is refused when you have not
                allowed that for this map
                new: agents may change the new map directly from the start, if you allowed
                that for new maps with mapora agents --new-maps --allow-direct
  --read-only   mcp: the agent may read the map, not change it
  --allow-direct
                agents: let agents change this map directly. Asks for you at the keyboard,
                so it cannot be run by a program. The app's Suggestions pane does the same
  --suggest-only
                agents: take that back - agents can only suggest changes to this map
  --allow-linked
                agents: lists the maps this one links to, and those they link to, and lets agents
                working on this one read the ones you choose. Asks for you at the keyboard
  --no-linked   agents: take that back
  --known-maps [<folder>]
                agents: lists the maps in that folder and lets agents know the ones you choose
                exist, by name and a line you write. They can link topics to those, and not
                read them. Asks for you at the keyboard. With no folder: what is on the list
  --forget-maps agents: empty that list
  --allow-known agents --new-maps: a map an agent makes joins that list by itself. Asks for you
                at the keyboard
  --no-known    agents --new-maps: take that back
  --writes-per-minute <n>
                mcp: most writes the agent may make in a minute (default 120)
  --github <owner/repo>
                sync: a repository's milestones, issues and pull requests - read with
                \`gh\`'s login or GITHUB_TOKEN, never written anywhere
  --linear <TEAM>
                sync: a Linear team's issues, by projects - read with LINEAR_API_KEY
  --days <n>    sync: how long finished work stays in the mirror (default 14)
  --notes       sync: bring each issue's text into its note, kept up to date until
                you edit the note - then it is yours (off: notes are all yours)
  --under <id>  sync: where a new mirror goes (default: the central topic)
  --every <m>   sync: keep running, syncing every m minutes
  --quiet       only report failures
  --version
  --help

Exit code is non-zero when anything fails, so this is usable in a script.`;

function fail(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

function containerPathFor(input: string, out: string | undefined): string {
  if (out !== undefined) return resolve(out);
  return resolve(input.replace(/\.mmap$/i, '') + '.mapora');
}

async function readMmap(path: string): Promise<Uint8Array> {
  try {
    return new Uint8Array(await readFile(path));
  } catch {
    return fail(`cannot read ${path}`);
  }
}

const now = (): Instant => new Date().toISOString() as Instant;
/** Who makes a map from the command line. */
const LOCAL = 'user:local' as ActorRef;

async function commandFidelity(input: string, quiet: boolean): Promise<void> {
  const { fidelity, warnings } = importMmap(await readMmap(input), { now: now() });
  if (!quiet) process.stdout.write(`${describeFidelity(fidelity)}\n`);
  for (const warning of warnings) process.stdout.write(`warning: ${warning}\n`);
}

/** Make an empty map, for a project that has none yet. */
async function commandNew(
  target: string,
  direct: boolean,
  quiet: boolean,
): Promise<void> {
  const root = resolve(target);
  const at = now();
  const id = await makeMap(root, LOCAL, at);
  const whyNot = direct ? startDirect(profileGrantsFile(), root, id, at) : undefined;
  if (quiet && whyNot === undefined) return;
  process.stdout.write(
    `made ${root}\n` +
      (direct && whyNot === undefined
        ? `  agents may change it directly, as you allow for new maps. To take that back:\n` +
          `  ${agentsLine(root)('--suggest-only')}\n`
        : (whyNot === undefined ? '' : `  not started with direct writes: ${whyNot}\n`) +
          `  agents may suggest changes to it. To let them change it directly, run this yourself:\n` +
          `  ${agentsLine(root)('--allow-direct')}\n`),
  );
  // `mapora mcp` with no map named serves a folder's only map, so a second
  // one stops it: better said now than found out at the next start.
  const folder = dirname(root);
  const project = basename(folder) === 'docs' ? dirname(folder) : folder;
  const found = findMap(project);
  if (found.kind === 'several') {
    process.stdout.write(
      `note: ${project} now has ${found.maps.length} maps, so mapora mcp has to be told which to serve:\n` +
        found.maps.map((map) => `  ${map}\n`).join(''),
    );
  }
}

async function commandImport(
  input: string,
  out: string | undefined,
  quiet: boolean,
): Promise<void> {
  const { document, fidelity, warnings } = importMmap(await readMmap(input), {
    now: now(),
  });
  check(document, 'the imported document');
  if (!quiet) process.stdout.write(`${describeFidelity(fidelity)}\n`);
  for (const warning of warnings) process.stdout.write(`warning: ${warning}\n`);
  await saveAndVerify(document, containerPathFor(input, out), quiet);
}

/** M1's walking skeleton, end to end, in one command. */
async function commandRoundtrip(
  input: string,
  out: string | undefined,
  quiet: boolean,
): Promise<void> {
  const imported = importMmap(await readMmap(input), { now: now() });
  check(imported.document, 'the imported document');

  // Edit something real: rename the root through the one mutation path, which
  // exercises apply, the invariant check and the exact inverse.
  const root = imported.document.topics.find((t) => t.parent === null)!;
  const label = root.text.map((r) => r.t).join('');
  const edited = apply(
    imported.document,
    [
      {
        op: 'patchTopic',
        id: root.id,
        patch: { text: [{ t: label === '' ? 'Imported map' : `${label} (imported)` }] },
      },
    ],
    { actor: 'local:cli' as ActorRef, at: now() },
  );
  if (!edited.ok)
    fail(`the edit was rejected: ${edited.error.code} ${edited.error.message}`);

  // And undo it, to prove the inverse really is one.
  const undone = apply(edited.document, edited.inverse, {
    actor: 'local:cli' as ActorRef,
    at: now(),
  });
  if (!undone.ok) fail(`the undo was rejected: ${undone.error.message}`);

  const stripProvenance = (doc: MaporaDocument): string =>
    serialiseDocument({
      ...doc,
      topics: doc.topics.map(({ provenance: _drop, ...rest }) => rest),
    });
  if (stripProvenance(undone.document) !== stripProvenance(imported.document)) {
    fail('undo did not restore the document');
  }

  check(edited.document, 'the edited document');
  if (!quiet) {
    process.stdout.write(`${describeFidelity(imported.fidelity)}\n`);
    process.stdout.write(
      `\nedited the root, and undid it: the inverse restored the document\n`,
    );
  }
  for (const warning of imported.warnings) process.stdout.write(`warning: ${warning}\n`);

  await saveAndVerify(edited.document, containerPathFor(input, out), quiet);
  if (!quiet)
    process.stdout.write(`\nwalking skeleton complete: open, edit, save, reopen.\n`);
}

/** Which topics may be out of date, by the files they name. Reads the map and changes nothing. */
async function commandCheck(target: string, quiet: boolean): Promise<void> {
  const root = resolve(target);
  const project = projectOf(root);
  if (project === undefined)
    fail(`${root} is not in a project folder, so there are no files to check it against`);
  const { outdated, current, without } = await checkSources(
    await peekContainer(new NodeFileStore(root)),
    projectFiles(project),
  );
  if (!quiet) process.stdout.write(`${root}\n  against ${project}\n`);
  for (const { topic, sources } of outdated) {
    process.stdout.write(`\n  ${oneLine(topic.text.map((run) => run.t).join(''))}\n`);
    for (const { source, now, why } of sources) {
      process.stdout.write(
        `    ${now}: ${oneLine(source.path)}${why === undefined ? '' : ` - ${why}`} (checked ${source.checkedAt.slice(0, 10)})\n`,
      );
    }
  }
  if (!quiet) {
    process.stdout.write(
      `\n  ${outdated.length} to check, ${current} unchanged, ${without} without sources\n`,
    );
  }
  if (outdated.length > 0) process.exitCode = 1;
}

/** Text from a map on a terminal: one line, and nothing in it that does not show. */
const oneLine = (text: string) =>
  revealInvisible(text.replace(/\s+/g, ' ')).trim() || 'Untitled';

async function commandValidate(target: string, quiet: boolean): Promise<void> {
  const opened = await openContainer(new NodeFileStore(resolve(target)));
  check(opened.document, target);

  if (!quiet) {
    process.stdout.write(
      `${target}\n` +
        `  format ${opened.meta.formatVersion}, generation ${opened.meta.generation}\n` +
        `  ${opened.document.topics.length} topics, ${opened.document.relations?.length ?? 0} relations\n` +
        `  recovery: ${opened.recovery}\n` +
        `  edited outside Mapora: ${opened.externallyEdited ? 'YES' : 'no'}\n` +
        `  invariants and schema: ok\n`,
    );
  }
  if (opened.externallyEdited) {
    process.stdout.write(
      '\nnote: document.json does not match the hash in meta.json. That is not\n' +
        'corruption - it means the file was edited by hand or merged by git, and\n' +
        'Mapora will replay the difference as an edit when it next opens it.\n',
    );
  }
}

/** `mapora agents` on this map, as a line the person can copy and run. */
function agentsLine(root: string): CommandLine {
  return (action) =>
    action === '--known-maps' || action === '--forget-maps'
      ? knownMapsLine(action)
      : `${programLine()} agents "${root}" ${action}`;
}

/**
 * Serve one map to one agent. Whoever starts it decides which map, who the
 * agent is and whether it suggests or only reads - the map cannot (ADR-0012).
 * Whether it may write directly is not theirs to decide alone: that takes
 * the person's allowance for this map (ADR-0032).
 */
async function commandMcp(
  target: string | undefined,
  agent: string | undefined,
  levels: readonly AgentLevel[],
  perMinute: string | undefined,
): Promise<void> {
  if (agent === undefined || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(agent)) {
    fail(
      'mcp needs --agent <name>: lowercase letters, digits and dashes, as in --agent claude',
    );
  }
  if (levels.length > 1)
    fail('--suggest, --direct and --read-only cannot be used together');
  // Nothing said: the map decides - direct where its person allowed that,
  // suggesting everywhere else (ADR-0033).
  const level = levels[0] ?? 'as-allowed';
  const writesPerMinute = perMinute === undefined ? undefined : Number(perMinute);
  if (
    writesPerMinute !== undefined &&
    (!Number.isInteger(writesPerMinute) || writesPerMinute < 1)
  ) {
    fail('--writes-per-minute needs a whole number of at least 1');
  }
  const start = {
    agent,
    level,
    ...(writesPerMinute !== undefined ? { writesPerMinute } : {}),
  };
  const open = async (root: string): Promise<AgentWorkspace> => {
    const workspace = await openForAgent(
      root,
      start,
      profileGrantsFile(),
      agentsLine(root),
    );
    const as =
      level === 'read'
        ? 'read only'
        : level === 'suggest'
          ? 'suggesting'
          : level === 'write'
            ? 'writing directly, as you allowed for this map'
            : (await workspace.writesDirectly())
              ? 'writing directly, as you allowed for this map - suggesting instead if you take that back'
              : 'suggesting - writing directly only if you allow that for this map';
    process.stderr.write(`mapora mcp: serving ${root} to agent:${agent}, ${as}\n`);
    return workspace;
  };
  if (target !== undefined) return serveStdio(serving(await open(resolve(target))));

  // No map named: the project's own, from the folder the agent's client
  // started this in - and with none there yet, wait for one (ADR-0034).
  const project = new ProjectMap({
    folder: process.cwd(),
    agent,
    level,
    grantsFile: profileGrantsFile(),
    open,
    now,
    agentsLine,
    newMapsLine: newMapsLine('--allow-direct'),
  });
  if (!(await project.start())) {
    process.stderr.write(
      `mapora mcp: no map in ${process.cwd()} yet - waiting for one, for agent:${agent}\n`,
    );
  }
  await serveStdio(project);
}

/** `mapora agents --known-maps`, as a line - for the person to put their folder in. */
const knownMapsLine: CommandLine = (action) =>
  `${programLine()} agents ${action === '--known-maps' ? `${action} "<the folder your maps are in>"` : action}`;

/** `mapora agents --new-maps`, as a line the person can copy and run. */
const newMapsLine: CommandLine = (action) =>
  `${programLine()} agents --new-maps ${action}`;

/**
 * Say what agents may do to a map - or to the maps they make; allow direct
 * writes, at a keyboard; or take that back.
 */
async function commandAgents(
  target: string | undefined,
  newMaps: boolean,
  allow: boolean,
  suggestOnly: boolean,
  allowLinked: boolean,
  noLinked: boolean,
  knownMaps: boolean,
  forget: boolean,
  allowKnown: boolean,
  noKnown: boolean,
): Promise<void> {
  if ((allowKnown || noKnown) && !newMaps)
    fail('--allow-known and --no-known go with --new-maps');
  if (
    (knownMaps || forget) &&
    (newMaps || allow || suggestOnly || allowLinked || noLinked || (knownMaps && forget))
  )
    fail('--known-maps and --forget-maps are used alone');
  if (forget && target !== undefined)
    fail('--forget-maps empties the whole list - give it nothing else');
  if (
    [allow, suggestOnly, allowLinked, noLinked, allowKnown, noKnown].filter(Boolean)
      .length > 1
  )
    fail(
      '--allow-direct, --suggest-only, --allow-linked, --no-linked, --allow-known and --no-known are used one at a time',
    );
  if (newMaps && (allowLinked || noLinked))
    fail(
      '--allow-linked and --no-linked are about one map - name it, without --new-maps',
    );
  if (newMaps && target !== undefined)
    fail('--new-maps is about the maps agents make, not one map - leave the map out');
  if (!newMaps && !knownMaps && !forget && target === undefined)
    fail('agents needs a map, or --new-maps for the maps agents make');
  const action = allow ? 'allow' : suggestOnly ? 'revoke' : 'show';
  const deps: Omit<AgentsDeps, 'command'> = {
    grantsFile: profileGrantsFile(),
    keyboard: {
      interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
      ask: async (question) => {
        const lines = createInterface({ input: process.stdin, output: process.stdout });
        try {
          return await lines.question(question);
        } finally {
          lines.close();
        }
      },
    },
    say: (line) => process.stdout.write(`${line}\n`),
    now,
  };
  const known = { ...deps, command: knownMapsLine };
  if (forget) return forgetMaps(known);
  if (knownMaps)
    return target === undefined ? showKnownMaps(known) : chooseKnownMaps(target, known);
  if (target === undefined) {
    const about = { ...deps, command: newMapsLine };
    if (allowKnown || noKnown)
      return newMapsKnownCommand(allowKnown ? 'allow' : 'revoke', about);
    await newMapsCommand(action, about);
    if (action === 'show') await newMapsKnownCommand('show', about);
    return;
  }
  const root = resolve(target);
  const linked = { ...deps, command: agentsLine(root) };
  if (allowLinked) return linkedCommand(root, 'allow', linked);
  if (noLinked) return linkedCommand(root, 'revoke', linked);
  await agentsCommand(root, action, { ...deps, command: agentsLine(root) });
  if (action === 'show') {
    await linkedCommand(root, 'show', linked);
    const count = readKnownMaps(deps.grantsFile).length;
    deps.say(
      `  agents on any map know of ${count === 0 ? 'no other map' : `${count} map${count === 1 ? '' : 's'}, by name, and may link topics to ${count === 1 ? 'it' : 'them'}`}\n` +
        `  to see or change that:  ${programLine()} agents --known-maps`,
    );
  }
}

/**
 * Mirror GitHub and Linear into the map, once or every few minutes - one more
 * writer on its folder, so the open app takes it in (ADR-0027).
 */
async function commandSync(
  target: string,
  values: {
    readonly github?: readonly string[];
    readonly linear?: readonly string[];
    readonly days?: string;
    readonly notes?: boolean;
    readonly under?: string;
    readonly every?: string;
  },
): Promise<void> {
  const github = values.github ?? [];
  const linear = values.linear ?? [];
  if (github.length === 0 && linear.length === 0)
    fail('sync needs at least one --github owner/repo or --linear TEAM');
  const days = values.days === undefined ? 14 : Number(values.days);
  if (!Number.isInteger(days) || days < 0 || days > 3650)
    fail('--days needs a whole number of days');
  const every = values.every === undefined ? undefined : Number(values.every);
  if (every !== undefined && (!Number.isFinite(every) || every < 1))
    fail('--every needs at least 1 minute');
  if (
    values.under !== undefined &&
    !/^t_[0-9abcdefghjkmnpqrstvwxyz]{26}$/.test(values.under)
  ) {
    fail(
      '--under needs a topic id, as get_outline or the CLI shows them: t_ and 26 letters and digits',
    );
  }
  const root = resolve(target);
  if (!existsSync(join(root, 'document.json'))) {
    await makeMap(root, LOCAL, now());
    process.stdout.write(`no map at ${root} - made one\n`);
  }
  const map = await SharedMap.open(new NodeFileStore(root));
  const options = {
    github,
    linear,
    days,
    notes: values.notes === true,
    ...(values.under !== undefined ? { under: values.under as TopicId } : {}),
    say: (line: string) => process.stdout.write(`${line}\n`),
  };
  const ok = await syncOnce(map, options, now);
  if (every === undefined) {
    if (!ok) process.exit(1);
    return;
  }
  process.stdout.write(
    `syncing every ${every} minute${every === 1 ? '' : 's'} - Ctrl+C to stop\n`,
  );
  for (;;) {
    await new Promise((done) => setTimeout(done, every * 60_000));
    process.stdout.write(`${new Date().toLocaleTimeString()}\n`);
    await syncOnce(map, options, now);
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      agent: { type: 'string' },
      'read-only': { type: 'boolean', default: false },
      suggest: { type: 'boolean', default: false },
      direct: { type: 'boolean', default: false },
      'allow-direct': { type: 'boolean', default: false },
      'suggest-only': { type: 'boolean', default: false },
      'allow-linked': { type: 'boolean', default: false },
      'no-linked': { type: 'boolean', default: false },
      'known-maps': { type: 'boolean', default: false },
      'forget-maps': { type: 'boolean', default: false },
      'allow-known': { type: 'boolean', default: false },
      'no-known': { type: 'boolean', default: false },
      'new-maps': { type: 'boolean', default: false },
      github: { type: 'string', multiple: true },
      linear: { type: 'string', multiple: true },
      days: { type: 'string' },
      notes: { type: 'boolean', default: false },
      under: { type: 'string' },
      every: { type: 'string' },
      'writes-per-minute': { type: 'string' },
      quiet: { type: 'boolean', default: false },
      version: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  const [command, target] = positionals;
  if (values.version === true) {
    process.stdout.write(`${VERSION ?? 'run from the source'}\n`);
    return;
  }
  if (values.help === true || command === undefined) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(command === undefined && values.help !== true ? 1 : 0);
  }
  // The two that may be given no map: the folder's own, and the maps agents make.
  if (command === 'mcp') {
    return commandMcp(
      target,
      values.agent,
      [
        ...(values['read-only'] === true ? (['read'] as const) : []),
        ...(values.suggest === true ? (['suggest'] as const) : []),
        ...(values.direct === true ? (['write'] as const) : []),
      ],
      values['writes-per-minute'],
    );
  }
  if (command === 'agents') {
    return commandAgents(
      target,
      values['new-maps'] === true,
      values['allow-direct'] === true,
      values['suggest-only'] === true,
      values['allow-linked'] === true,
      values['no-linked'] === true,
      values['known-maps'] === true,
      values['forget-maps'] === true,
      values['allow-known'] === true,
      values['no-known'] === true,
    );
  }
  if (target === undefined) fail(`${command} needs a file`);
  const quiet = values.quiet === true;

  switch (command) {
    case 'new':
      return commandNew(target, values.direct === true, quiet);
    case 'fidelity':
      return commandFidelity(target, quiet);
    case 'import':
      return commandImport(target, values.out, quiet);
    case 'roundtrip':
      return commandRoundtrip(target, values.out, quiet);
    case 'validate':
      return commandValidate(target, quiet);
    case 'check':
      return commandCheck(target, quiet);
    case 'sync':
      return commandSync(target, values);
    default:
      return fail(`unknown command "${command}"\n\n${USAGE}`);
  }
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
