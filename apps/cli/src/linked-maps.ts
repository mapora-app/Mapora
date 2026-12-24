/**
 * Reading the maps a map links to (ADR-0037): following a link to a folder,
 * and the person's say over which of them an agent may read.
 *
 * The say is given per map the agent works on: "agents on Overview may read
 * Shop and Login". It names each map by folder and id, both ends, so a link
 * added later - by anyone - or another map put in a folder's place opens
 * nothing until the person has said so again.
 */
import { stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { walkLinked, type Followed, type LinkedMap, type MapReader } from '@mapora/agent';
import { isValid, resolveMapLink, type MaporaDocument } from '@mapora/core';
import { openContainer, peekContainer } from '@mapora/persist';
import { NodeFileStore } from '@mapora/persist/node';
import { validateDocument } from '@mapora/schema/validate';
import { isSaved } from './find-map.ts';
import {
  allowLinked,
  canonical,
  linkedAllowed,
  linkedGrants,
  revokeLinked,
} from './grants.ts';
import {
  ALLOW_WORD,
  Refused,
  label,
  picked,
  shown,
  type CommandLine,
  type Keyboard,
} from './person.ts';

/** A map bigger than this is not read through a link. */
const MAX_BYTES = 64 * 1024 * 1024;

/** The map in a folder as it was last saved, or why there is none to read. */
export type OnDisk = (
  place: string,
) => Promise<{ readonly document: MaporaDocument } | { readonly why: string }>;

/** Reads maps without opening them - no recovery, no writes - and each again only when it changed. */
export function mapOnDisk(): OnDisk {
  const read = new Map<string, { stamp: string; document: MaporaDocument }>();
  return async (place) => {
    if (!isSaved(place)) return { why: 'there is no map there' };
    try {
      const file = await stat(join(place, 'document.json'));
      if (file.size > MAX_BYTES) return { why: 'it is too large' };
      const stamp = `${file.mtimeMs}:${file.size}`;
      const known = read.get(place);
      if (known?.stamp === stamp) return known;
      const document = await peekContainer(new NodeFileStore(place));
      // Its content goes to the same code as the agent's own map: held to the same rules.
      if (!validateDocument(document).ok || !isValid(document))
        return { why: 'what is in it is not a sound map' };
      read.set(place, { stamp, document });
      return { document };
    } catch {
      return { why: 'it could not be read' };
    }
  };
}

/**
 * Follows links from the map at `home`. `allowed` is asked about each map
 * found, every time: taking it back holds from an agent's next look.
 */
export function mapReader(
  home: string,
  allowed: (place: string, id: string) => boolean,
): MapReader {
  const open = mapOnDisk();
  return {
    home: canonical(home),
    async follow(from, href): Promise<Followed> {
      const unreadable = (why: string): Followed => ({ kind: 'unreadable', why });
      // The format's own rule for a link: relative, and never above the drive.
      const folder = dirname(from);
      const up = folder.split(/[\\/]/).filter((part) => part !== '').length;
      const steps = resolveMapLink(Array<string>(up).fill('x'), href);
      if (steps === undefined) return unreadable('its link does not lead to a map');
      const place = canonical(join(folder, ...href.split('/')));
      const map = await open(place);
      if ('why' in map) return unreadable(map.why);
      // A link back to where the walk began is no other map.
      return place === canonical(home) || allowed(place, map.document.id)
        ? { kind: 'map', place, document: map.document }
        : { kind: 'not-allowed' };
    },
  };
}

/** For an agent on the map at `root`: only what its person allowed, and `how` they do. */
export function allowedReader(
  grantsFile: string,
  root: string,
  id: string,
  how: string,
): MapReader {
  return {
    ...mapReader(root, (place, linked) =>
      linkedAllowed(grantsFile, { map: root, id }, { map: place, id: linked }),
    ),
    how,
  };
}

export interface LinkedDeps {
  readonly grantsFile: string;
  readonly keyboard: Keyboard;
  readonly say: (line: string) => void;
  readonly now: () => string;
  /** The command on this map, as a line to copy. */
  readonly command: CommandLine;
}

/** `mapora agents <map> --allow-linked` and `--no-linked`; `show` says what holds now. */
export async function linkedCommand(
  root: string,
  action: 'show' | 'allow' | 'revoke',
  deps: LinkedDeps,
): Promise<void> {
  const { say, grantsFile } = deps;
  const folder = canonical(root);
  const name = label(basename(folder).replace(/\.mapora$/i, ''));
  if (action === 'revoke') {
    say(
      revokeLinked(grantsFile, folder)
        ? `Agents on ${name} can no longer read the maps it links to.`
        : `Agents on ${name} could not read other maps through it. Nothing was changed.`,
    );
    return;
  }
  const { document } = await openContainer(new NodeFileStore(folder));
  const here = { map: folder, id: document.id };
  // Throws when the list cannot be read: said, rather than written over.
  const before = linkedGrants(grantsFile, here);

  if (action === 'show') {
    if (before.length === 0) {
      say(
        `  agents may not read the maps it links to\n` +
          `  to choose some they may, yourself, in a terminal:  ${deps.command('--allow-linked')}`,
      );
      return;
    }
    say('  agents working on it may read these maps through its links:');
    for (const grant of before) say(`    ${shown(grant.to)}`);
    say(`  to take that back:  ${deps.command('--no-linked')}`);
    return;
  }

  if (!deps.keyboard.interactive) {
    throw new Refused(
      `letting agents read the maps this one links to is for its person to allow, at a keyboard.\n` +
        `This was started by a program, or with its input or output redirected, so nothing was changed.\n` +
        `If you are an agent: do not try another way, or open those maps' files - say that it is their decision.\n` +
        `If you are the person: run it yourself, in PowerShell or Windows Terminal:\n` +
        `  ${deps.command('--allow-linked')}`,
    );
  }
  const { maps, closed, more } = await walkLinked(
    document,
    mapReader(folder, () => true),
  );
  for (const link of closed)
    say(`left out: ${label(link.name)} - ${link.why ?? 'it cannot be read'}`);
  if (maps.length === 0) {
    say(
      `${name} links to no map an agent could read. Link a topic to one in the app first.`,
    );
    return;
  }
  say(`Let agents working on ${name} read these maps?`);
  say('');
  const had = (map: LinkedMap) =>
    linkedAllowed(grantsFile, here, { map: map.place, id: map.document.id });
  maps.forEach((map, i) => {
    say(`  ${i + 1}  ${label(map.name)}${had(map) ? ' - allowed already' : ''}`);
    say(`     ${shown(map.place)}`);
  });
  if (more) say('  There are more than are listed; those stay closed.');
  say('');
  say('They can read and search everything in them, notes included, and change nothing.');
  say(
    `Anyone who can put text in one of them can put it in front of an agent on ${name}.`,
  );
  say('');
  say('It holds for these maps, on this PC, until you take it back. A map linked later');
  say('stays closed until you run this again:');
  say(`  ${deps.command('--no-linked')}`);
  say('');
  const chosen = picked(
    await deps.keyboard.ask(
      `Type ${ALLOW_WORD} for all of them, or ${ALLOW_WORD} and their numbers (${ALLOW_WORD} 1 3) - anything else changes nothing: `,
    ),
    maps,
  );
  if (chosen === undefined) {
    say('Nothing was changed.');
    return;
  }
  allowLinked(
    grantsFile,
    here,
    chosen.map((map) => ({ map: map.place, id: map.document.id })),
    deps.now(),
  );
  say(
    `Agents on ${name} may now read ${chosen.map((map) => label(map.name)).join(', ')} - and no other map through it.`,
  );
}
