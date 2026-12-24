/**
 * Which map `mapora mcp` serves when it is not told: the one in the folder it
 * was started in. Claude Code and Codex start a server in the project they
 * work on, so one registration - with no map in it - serves each project's
 * own map, wherever that project is.
 *
 * Deliberately narrow, because the map found is the map an agent writes to,
 * and possibly writes to directly (ADR-0033):
 *
 * - Only the folder itself and its `docs` folder. Never a parent: a project
 *   with no map of its own must not be served the person's other map one
 *   folder up, where a folder of projects may well hold one.
 * - Exactly one. Two maps is a question for the person, not a guess.
 * - Only real folders. A link named `x.mapora` in a cloned repository could
 *   point at any map on the machine, an allowed one among them, so a link is
 *   never picked up here. Named on the command line it is the person's
 *   choice and is served as before.
 */
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export type Found =
  | { readonly kind: 'found'; readonly map: string }
  | { readonly kind: 'none'; readonly skipped: readonly string[] }
  | { readonly kind: 'several'; readonly maps: readonly string[] };

const MAP = /\.mapora$/i;

/** What `path` is, without following a link: a link is neither. */
export function kindOf(path: string): 'folder' | 'link' | 'other' | 'nothing' {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return 'link'; // junctions too, on Windows
    return stat.isDirectory() ? 'folder' : 'other';
  } catch {
    return 'nothing';
  }
}

export function findMap(folder: string): Found {
  if (MAP.test(basename(folder)) && kindOf(folder) === 'folder')
    return { kind: 'found', map: folder };

  const maps: string[] = [];
  const skipped: string[] = [];
  const look = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (!MAP.test(name)) continue;
      const path = join(dir, name);
      const kind = kindOf(path);
      if (kind === 'folder') maps.push(path);
      else if (kind === 'link') skipped.push(path);
    }
  };
  look(folder);
  const docs = join(folder, 'docs');
  if (kindOf(docs) === 'folder') look(docs);

  if (maps.length === 1) return { kind: 'found', map: maps[0]! };
  if (maps.length > 1) return { kind: 'several', maps };
  return { kind: 'none', skipped };
}

/**
 * Whether the map in `root` has been saved whole at least once. `meta.json`
 * is the last file a save puts in place. Opening a map before that would
 * take the save under way for one that died, and clear its files away from
 * under whoever is making it.
 */
export function isSaved(root: string): boolean {
  return existsSync(join(root, 'meta.json'));
}

/** A drive or the person's own folder: where a client starts a server when it has no project. */
export function isProject(folder: string, home = userInfo().homedir): boolean {
  const here = resolve(folder);
  const same = (a: string, b: string) =>
    process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  return dirname(here) !== here && !same(here, resolve(home));
}
