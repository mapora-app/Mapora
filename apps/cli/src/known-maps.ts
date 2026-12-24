/**
 * The maps agents may know of (ADR-0038): the person's list, how it is made,
 * and what an agent is told from it.
 *
 * Knowing is a name and a line about it. It opens nothing: what is in a map
 * is read only where the person allowed that too (ADR-0037), and a link an
 * agent makes to one changes nothing about it.
 *
 * Maps are looked for only here, only in the folder the person names, and
 * only when they run the command.
 */
import { lstatSync, readdirSync } from 'node:fs';
import { basename, join, parse, resolve } from 'node:path';
import type { KnownMap, MapList } from '@mapora/agent';
import { isContainerName, linkKind, relativeMapLink } from '@mapora/core';
import { isProject, isSaved, kindOf } from './find-map.ts';
import {
  canonical,
  forgetKnownMaps,
  newMapsKnownSince,
  readKnownMaps,
  samePath,
  setNewMapsKnown,
  writeKnownMaps,
  type KnownEntry,
} from './grants.ts';
import { mapOnDisk, type OnDisk } from './linked-maps.ts';
import {
  ALLOW_WORD,
  Refused,
  label,
  picked,
  shown,
  type CommandLine,
  type Keyboard,
} from './person.ts';

/** How far below the folder named to look, and how much of it. */
const MAX_DEPTH = 5;
const MAX_FOLDERS = 20_000;
const MAX_FOUND = 100;
/** Never the person's maps, and often huge. */
const SKIPPED = new Set(['node_modules', 'target', 'dist', 'build', 'vendor']);
/** The longest line about a map. */
const MAX_ABOUT = 200;

const nameOf = (place: string) => basename(place).replace(/\.mapora$/i, '');

/** The link from the map at `from` to the one at `to`, or undefined when no link can lead there. */
export function linkBetween(from: string, to: string): string | undefined {
  const [a, b] = [parse(from), parse(to)];
  if (!samePath(a.root, b.root)) return undefined;
  const steps = (path: string) => path.split(/[\\/]/).filter((part) => part !== '');
  const href = relativeMapLink(
    steps(a.dir.slice(a.root.length)),
    steps(to.slice(b.root.length)),
  );
  return linkKind(href) === 'map' && isContainerName(href) ? href : undefined;
}

/** For an agent on the map at `root`, whose id is `id`: the list as it is at each look. */
export function knownTo(
  grantsFile: string,
  root: string,
  id: string,
  how: string,
): MapList {
  const open = mapOnDisk();
  const home = canonical(root);
  return {
    how,
    async read() {
      let list: readonly KnownEntry[];
      try {
        list = readKnownMaps(grantsFile);
      } catch {
        return { maps: [], gone: 0 }; // one that cannot be read names nothing
      }
      const maps: KnownMap[] = [];
      let gone = 0;
      for (const entry of list) {
        if (samePath(entry.map, home) || entry.id === id) continue;
        if (!(await isStill(entry, open)) || maps.some((map) => map.id === entry.id)) {
          gone++;
          continue;
        }
        const href = linkBetween(home, entry.map);
        maps.push({
          id: entry.id,
          name: nameOf(entry.map),
          ...(entry.about !== undefined ? { about: entry.about } : {}),
          ...(href !== undefined ? { href } : {}),
        });
      }
      return { maps, gone };
    },
  };
}

/** Is the map the person put on the list in its folder now - and the folder no link to another? */
async function isStill(entry: KnownEntry, open: OnDisk): Promise<boolean> {
  if (!samePath(canonical(entry.map), entry.map)) return false;
  const map = await open(entry.map);
  return 'document' in map && map.document.id === entry.id;
}

/** Every map in `folder` and below: real folders only, saved whole at least once. */
function mapsIn(folder: string): { maps: string[]; more: boolean } {
  const maps: string[] = [];
  let looked = 0;
  let more = false;
  let level = [folder];
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (++looked > MAX_FOLDERS || maps.length >= MAX_FOUND) return { maps, more: true };
      let names: string[];
      try {
        names = readdirSync(dir).sort();
      } catch {
        continue; // not the person's to read, or gone meanwhile
      }
      for (const name of names) {
        const path = join(dir, name);
        if (isContainerName(name)) {
          if (kindOf(path) === 'folder' && isSaved(path)) maps.push(canonical(path));
        } else if (!name.startsWith('.') && !SKIPPED.has(name.toLowerCase())) {
          try {
            if (lstatSync(path).isDirectory()) next.push(path);
          } catch {
            continue;
          }
        }
      }
    }
    if (depth === MAX_DEPTH && next.length > 0) more = true;
    level = next;
  }
  return { maps: maps.slice(0, MAX_FOUND), more: more || maps.length > MAX_FOUND };
}

export interface KnownDeps {
  readonly grantsFile: string;
  readonly keyboard: Keyboard;
  readonly say: (line: string) => void;
  readonly now: () => string;
  readonly command: CommandLine;
}

/** `mapora agents --known-maps`: say which maps are on the list. */
export function showKnownMaps(deps: KnownDeps): void {
  const { say } = deps;
  const list = readKnownMaps(deps.grantsFile);
  const joins = newMapsKnownSince(deps.grantsFile) !== undefined;
  if (joins) say('A map an agent makes joins this list by itself, as you allowed.');
  if (list.length === 0) {
    say('Agents know of no map but the one they work on.');
    say('To choose some they may know of, and link topics to, yourself, in a terminal:');
    say(`  ${deps.command('--known-maps')}`);
    return;
  }
  say('Agents may know of these maps, and link topics to them - not read them:');
  for (const entry of list) {
    say(
      `  ${label(nameOf(entry.map))}${entry.about === undefined ? '' : ` - ${shown(entry.about)}`}${entry.madeBy === undefined ? '' : ` (added when ${shown(entry.madeBy)} made it)`}`,
    );
    say(`     ${shown(entry.map)}`);
  }
  say('To change the list, run it on the folder they are in:');
  say(`  ${deps.command('--known-maps')}`);
  say(`To empty it:  ${deps.command('--forget-maps')}`);
}

/** `--forget-maps`. Works on a list that cannot be read, too: no is always allowed. */
export function forgetMaps(deps: KnownDeps): void {
  forgetKnownMaps(deps.grantsFile);
  deps.say(
    'Agents now know of no map but the one they work on. Links already made stay.',
  );
  deps.say(
    'A map an agent makes does not join the list, either, until you allow that again.',
  );
}

/** `mapora agents --new-maps --allow-known` and `--no-known`: does a map an agent makes join the list? */
export async function newMapsKnownCommand(
  action: 'show' | 'allow' | 'revoke',
  deps: KnownDeps,
): Promise<void> {
  const { say, grantsFile } = deps;
  const since = newMapsKnownSince(grantsFile);
  if (action === 'revoke') {
    if (since !== undefined) setNewMapsKnown(grantsFile, undefined);
    say('A map an agent makes does not join the maps agents know of.');
    say(
      'Those that joined before stay on the list: mapora agents --known-maps shows it.',
    );
    return;
  }
  if (action === 'show') {
    say(
      since !== undefined
        ? `A map an agent makes joins the maps agents know of - you allowed that on ${since.slice(0, 10)}\n` +
            `  to take it back:  ${deps.command('--no-known')}`
        : `Other agents do not know of a map an agent makes until you put it on the list\n` +
            `  to let it join by itself, yourself, in a terminal:  ${deps.command('--allow-known')}`,
    );
    return;
  }
  if (since !== undefined) {
    say(`It does already - you allowed that on ${since.slice(0, 10)}.`);
    return;
  }
  if (!deps.keyboard.interactive) {
    throw new Refused(
      `letting the maps agents make join the ones agents know of is for the person to allow, at a keyboard.\n` +
        `This was started by a program, or with its input or output redirected, so nothing was changed.\n` +
        `If you are an agent: do not try another way - say that it is their decision.\n` +
        `If you are the person: run it yourself, in PowerShell or Windows Terminal:\n` +
        `  ${deps.command('--allow-known')}`,
    );
  }
  say('Let each map an agent makes join the maps agents know of?');
  say('');
  say('Every agent on every map of yours then sees its name, which you or the agent');
  say('chose, and can link topics to it. None can read it: that you allow map by map.');
  say('It covers only maps made with create_map from now on, not one you make or copy.');
  say('');
  say('It holds on this PC until you take it back:');
  say(`  ${deps.command('--no-known')}`);
  say('');
  const answer = await deps.keyboard.ask(
    `Type ${ALLOW_WORD} to allow it - anything else leaves it as it is: `,
  );
  if (answer.trim().toLowerCase() !== ALLOW_WORD) {
    say('Left as it is: a map joins the list when you put it there.');
    return;
  }
  setNewMapsKnown(grantsFile, deps.now());
  say('Allowed. The next map an agent makes joins the list.');
}

/**
 * Put the map just made at `root` on the list, if the person allowed that.
 * Only for one this process made a moment ago. With no line about it: that
 * would be one agent's words to every other, passed off as the person's.
 */
export function joinKnown(
  grantsFile: string,
  root: string,
  id: string,
  agent: string,
  now: string,
): 'joined' | 'not-allowed' | { readonly why: string } {
  try {
    if (newMapsKnownSince(grantsFile) === undefined) return 'not-allowed';
    const map = canonical(root);
    const others = readKnownMaps(grantsFile).filter((entry) => !samePath(entry.map, map));
    writeKnownMaps(grantsFile, [
      ...others,
      { map, id, madeBy: `agent:${agent}`, since: now },
    ]);
    return 'joined';
  } catch (error) {
    return { why: error instanceof Error ? error.message : String(error) };
  }
}

/** `mapora agents --known-maps <folder>`: the person picks from the maps in it. */
export async function chooseKnownMaps(folder: string, deps: KnownDeps): Promise<void> {
  const { say, keyboard, grantsFile } = deps;
  if (!keyboard.interactive) {
    throw new Refused(
      `which maps agents know of is for their person to choose, at a keyboard.\n` +
        `This was started by a program, or with its input or output redirected, so nothing was looked for or changed.\n` +
        `If you are an agent: do not look for maps another way - say that it is their decision.\n` +
        `If you are the person: run it yourself, in PowerShell or Windows Terminal:\n` +
        `  ${deps.command('--known-maps')}`,
    );
  }
  const place = canonical(resolve(folder));
  if (kindOf(place) !== 'folder') throw new Refused(`there is no folder ${shown(place)}`);
  if (!isProject(place)) {
    throw new Refused(
      `${shown(place)} is a whole drive or your own folder. Name the folder your maps are in.`,
    );
  }
  // Throws when the list cannot be read: said, rather than written over.
  const before = readKnownMaps(grantsFile);
  const { maps: places, more } = mapsIn(place);
  const open = mapOnDisk();
  const found: { map: string; id: string; was?: KnownEntry }[] = [];
  for (const map of places) {
    const read = await open(map);
    if ('why' in read) {
      say(`left out: ${label(nameOf(map))} - ${read.why}`);
      continue;
    }
    const { id } = read.document;
    const was = before.find((entry) => samePath(entry.map, map) && entry.id === id);
    found.push({ map, id, ...(was !== undefined ? { was } : {}) });
  }
  if (found.length === 0) {
    say(`There is no map in ${shown(place)}. Nothing was changed.`);
    return;
  }
  say('Let agents know of these maps?');
  say('');
  found.forEach(({ map, was }, i) => {
    say(`  ${i + 1}  ${label(nameOf(map))}${was === undefined ? '' : ' - on the list'}`);
    say(`     ${shown(map)}`);
  });
  if (more) say('  There is more in this folder than was looked through or is listed.');
  say('');
  say(
    'Every agent on every map of yours sees the name, and the line you write about it.',
  );
  say('It can link topics to them, in the way it makes any change on its map. It cannot');
  say('read them: that you allow map by map, with --allow-linked.');
  say('');
  say('Update the desktop app first. One from before this cannot save a map on which an');
  say('agent has suggested or made such a link - it stops, and the map stays as it was.');
  say('');
  const none = found.some(({ was }) => was !== undefined);
  const answer = await keyboard.ask(
    `Type ${ALLOW_WORD} for all of them, or ${ALLOW_WORD} and their numbers (${ALLOW_WORD} 1 3)${none ? ', or none to take these off the list' : ''} - anything else changes nothing: `,
  );
  const chosen =
    none && answer.trim().toLowerCase() === 'none' ? [] : picked(answer, found);
  if (chosen === undefined) {
    say('Nothing was changed.');
    return;
  }
  // What the list says of maps this did not find stays as it is.
  const others = before.filter(
    (entry) => !found.some(({ map }) => samePath(map, entry.map)),
  );
  const seen = new Map(others.map((entry) => [entry.id, entry.map]));
  for (const { map, id } of chosen) {
    const twin = seen.get(id);
    if (twin !== undefined) {
      // An agent names a map by its id, and one id must mean one map.
      say(
        `${shown(map)} is a copy of ${shown(twin)}. Only one of them can be on the list. Nothing was changed.`,
      );
      return;
    }
    seen.set(id, map);
  }
  const since = deps.now();
  const entries: KnownEntry[] = [];
  for (const { map, id, was } of chosen) {
    const had = was?.about;
    const typed = shown(
      await keyboard.ask(
        `A line for agents on what ${label(nameOf(map))} is about (Enter for ${had === undefined ? 'none' : `“${shown(had)}”, - for none`}): `,
      ),
    );
    const about = typed === '' ? had : typed === '-' ? undefined : typed;
    entries.push({
      map,
      id,
      ...(about !== undefined ? { about: [...about].slice(0, MAX_ABOUT).join('') } : {}),
      since: was?.since ?? since,
    });
  }
  writeKnownMaps(grantsFile, [...others, ...entries]);
  say(
    entries.length === 0
      ? 'Agents know of none of these maps any more. Links already made stay.'
      : `Agents may now know of ${entries.map(({ map }) => label(nameOf(map))).join(', ')}.`,
  );
}
