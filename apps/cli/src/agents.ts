/**
 * What an agent may do to a map, and the person's say over it (ADR-0032).
 *
 * An agent reads, or suggests - its changes held for the person to accept or
 * reject - or writes directly. The first two are for whoever starts the
 * server to choose. Writing directly is not: it takes the person's
 * allowance for that map, given in the app or at a keyboard, kept in their
 * profile (`grants.ts`), and looked up before every write. An agent started
 * with no level follows it: direct where allowed, suggesting elsewhere
 * (ADR-0033).
 */
import { basename } from 'node:path';
import { knownTo } from './known-maps.ts';
import { allowedReader } from './linked-maps.ts';
import { ALLOW_WORD, Refused, type CommandLine, type Keyboard } from './person.ts';
import { projectFiles, projectOf } from './project-files.ts';

export { ALLOW_WORD, Refused, type CommandLine, type Keyboard };
import { AgentWorkspace, type AgentIdentity, type AgentLevel } from '@mapora/agent';
import type { ActorRef } from '@mapora/core';
import { openContainer } from '@mapora/persist';
import { NodeFileStore } from '@mapora/persist/node';
import {
  allowDirect,
  allowNewMapsDirect,
  canonical,
  directAllowed,
  grantFor,
  newMapsDirectSince,
  revokeDirect,
  revokeNewMapsDirect,
} from './grants.ts';

export interface AgentStart {
  readonly agent: string;
  readonly level: AgentLevel;
  readonly writesPerMinute?: number;
}

/**
 * Open `root` for an agent. One started to write is refused unless the
 * person allowed that for this map, and is asked again before each write.
 */
export async function openForAgent(
  root: string,
  start: AgentStart,
  grantsFile: string,
  command: CommandLine,
): Promise<AgentWorkspace> {
  const project = projectOf(root);
  const identity: AgentIdentity = {
    actor: `agent:${start.agent}` as ActorRef,
    session: [...crypto.getRandomValues(new Uint8Array(8))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(''),
    level: start.level,
    ...(start.level === 'write' || start.level === 'as-allowed'
      ? {
          mayWriteDirectly: (map: { readonly id: string }) =>
            directAllowed(grantsFile, root, map.id),
        }
      : {}),
    ...(start.writesPerMinute !== undefined
      ? { writesPerMinute: start.writesPerMinute }
      : {}),
  };
  const workspace = await AgentWorkspace.open(
    new NodeFileStore(root),
    identity,
    undefined,
    project === undefined ? undefined : projectFiles(project),
    (map) => allowedReader(grantsFile, root, map.id, command('--allow-linked')),
    (map) => knownTo(grantsFile, root, map.id, command('--known-maps')),
  );
  if (
    start.level === 'write' &&
    !directAllowed(grantsFile, root, workspace.document.id)
  ) {
    throw new Refused(
      `agents may not change this map directly - its person has not allowed it:\n` +
        `  ${canonical(root)}\n` +
        `Without --direct an agent suggests its changes, and the person accepts or rejects each one in the app (Alt+S).\n` +
        `Allowing direct changes is the person's decision. They make it themselves, in the app's Suggestions pane,\n` +
        `or in a terminal:\n` +
        `  ${command('--allow-direct')}\n` +
        `It asks for them at the keyboard. An agent must not run it for them, or look for a way round it.`,
    );
  }
  return workspace;
}

export interface AgentsDeps {
  readonly grantsFile: string;
  readonly keyboard: Keyboard;
  readonly say: (line: string) => void;
  readonly now: () => string;
  readonly command: CommandLine;
}

/** `mapora agents <map>`: say what agents may do to it, allow direct writes, or take that back. */
export async function agentsCommand(
  root: string,
  action: 'show' | 'allow' | 'revoke',
  deps: AgentsDeps,
): Promise<void> {
  const folder = canonical(root);
  const { id } = (await openContainer(new NodeFileStore(folder))).document;
  const name = basename(folder).replace(/\.mapora$/i, '');
  const { grantsFile, say } = deps;

  if (action === 'revoke') {
    say(
      revokeDirect(grantsFile, folder)
        ? `Agents can now only suggest changes to "${name}". One that is running suggests from its next write.`
        : `Agents could already only suggest changes to "${name}". Nothing was changed.`,
    );
    return;
  }

  // Throws when the list cannot be read: said, rather than taken for "not allowed" and written over.
  const grant = grantFor(grantsFile, folder, id);
  if (action === 'show') {
    say(folder);
    say(
      '  agents may read it, and suggest changes for you to accept or reject in the app (Alt+S)',
    );
    say(
      grant !== undefined
        ? `  agents may change it directly - you allowed that on ${grant.since.slice(0, 10)}\n` +
            `  to take it back:  ${deps.command('--suggest-only')}`
        : `  agents may not change it directly\n` +
            `  to allow that, yourself, in a terminal:  ${deps.command('--allow-direct')}`,
    );
    return;
  }

  if (grant !== undefined) {
    say(
      `Agents may already change "${name}" directly - you allowed that on ${grant.since.slice(0, 10)}.`,
    );
    return;
  }
  if (!deps.keyboard.interactive) {
    throw new Refused(
      `allowing agents to change a map directly is for its person to do, at a keyboard.\n` +
        `This was started by a program, or with its input or output redirected, so nothing was changed.\n` +
        `If you are an agent: do not try another way - say that it is their decision, and suggest your changes instead.\n` +
        `If you are the person: run it yourself, in PowerShell or Windows Terminal:\n` +
        `  ${deps.command('--allow-direct')}`,
    );
  }
  say(`Allow agents to change "${name}" directly?`);
  say('');
  say(`  ${folder}`);
  say('');
  say('An agent working on this map will then change it straight away,');
  say('with nothing held for you to accept first. Each change still carries the');
  say("agent's name, the app tells you when changes arrive, and an agent can undo");
  say('its own session.');
  say('');
  say('It holds for this map in this folder on this PC, until you take it back:');
  say(`  ${deps.command('--suggest-only')}`);
  say('');
  const answer = await deps.keyboard.ask(
    `Type ${ALLOW_WORD} to allow it - anything else leaves it as it is: `,
  );
  if (answer.trim().toLowerCase() !== ALLOW_WORD) {
    say('Left as it is: agents can only suggest changes to this map.');
    return;
  }
  allowDirect(grantsFile, folder, id, deps.now());
  say(
    `Agents may now change "${name}" directly. One that is running does so from its next write.`,
  );
}

/**
 * `mapora agents --new-maps`: may an agent start a map IT MAKES with direct
 * writes, when the person asks for that? Said once, at a keyboard (ADR-0034).
 */
export async function newMapsCommand(
  action: 'show' | 'allow' | 'revoke',
  deps: AgentsDeps,
): Promise<void> {
  const { grantsFile, say } = deps;
  if (action === 'revoke') {
    revokeNewMapsDirect(grantsFile);
    say('Every map an agent makes from now on starts with suggestions only.');
    say(
      'Maps made before keep what they have: mapora agents <map> says, and changes it.',
    );
    return;
  }
  const since = newMapsDirectSince(grantsFile);
  if (action === 'show') {
    say(
      since !== undefined
        ? `Agents may start a map they make with direct writes, when you ask for that - you allowed it on ${since.slice(0, 10)}\n` +
            `  to take it back:  ${deps.command('--suggest-only')}`
        : `Every map an agent makes starts with suggestions only\n` +
            `  to let one start with direct writes when you ask, yourself, in a terminal:  ${deps.command('--allow-direct')}`,
    );
    return;
  }
  if (since !== undefined) {
    say(`Agents may already do that - you allowed it on ${since.slice(0, 10)}.`);
    return;
  }
  if (!deps.keyboard.interactive) {
    throw new Refused(
      `letting agents start new maps with direct writes is for the person to allow, at a keyboard.\n` +
        `This was started by a program, or with its input or output redirected, so nothing was changed.\n` +
        `If you are an agent: do not try another way - say that it is their decision, and suggest your changes instead.\n` +
        `If you are the person: run it yourself, in PowerShell or Windows Terminal:\n` +
        `  ${deps.command('--allow-direct')}`,
    );
  }
  say('Let agents start the maps they make with direct writes, when you ask for that?');
  say('');
  say('It covers only new, empty maps an agent makes. A map you have now, or make');
  say('yourself, or copy, keeps its own setting. An agent is told to do this only when');
  say('you ask for it; Mapora cannot check that you did. Each such map shows as allowed');
  say("in the app's Suggestions pane, and you can switch it back there.");
  say('');
  say('It holds on this PC until you take it back:');
  say(`  ${deps.command('--suggest-only')}`);
  say('');
  const answer = await deps.keyboard.ask(
    `Type ${ALLOW_WORD} to allow it - anything else leaves it as it is: `,
  );
  if (answer.trim().toLowerCase() !== ALLOW_WORD) {
    say('Left as it is: every map an agent makes starts with suggestions only.');
    return;
  }
  allowNewMapsDirect(grantsFile, deps.now());
  say(
    'Allowed. Say so when you ask an agent for a new map, and it can start with direct writes.',
  );
}

/**
 * Give the map just made at `root` direct writes, if the person allowed that
 * for new maps. Only for a map this process made a moment ago: its id is new
 * and nothing of the person's is in it, which is what they agreed to.
 * Returns why not, or undefined when it is done.
 */
export function startDirect(
  grantsFile: string,
  root: string,
  id: string,
  now: string,
): string | undefined {
  try {
    if (newMapsDirectSince(grantsFile) === undefined) {
      return 'the person has not allowed new maps to start with direct writes';
    }
    allowDirect(grantsFile, root, id, now);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
