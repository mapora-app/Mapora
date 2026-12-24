/**
 * Which maps the person lets agents change directly (ADR-0032).
 *
 * A list in the person's own profile, never in a map: a permission kept
 * inside a `.mapora` folder would arrive with any map someone sent, and
 * nothing written in a map may grant a capability (docs/05). An entry names
 * a folder AND the map in it, so a different map put at the same path is not
 * allowed by it, and neither is a copy of the map somewhere else.
 *
 * What this is: the one place Mapora's own agent server looks before it
 * writes for an agent. What it is not: a wall. An agent with a shell runs as
 * the person, and can edit this file, the map's files or Mapora's code as
 * they can. The list makes writing directly something no flag or tool gives
 * an agent by itself; getting round it takes an act nobody could mistake
 * for a default.
 */
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** One map agents may change directly. */
export interface Grant {
  /** The map's folder, as the file system names it. */
  readonly map: string;
  /** The id of the map that was in it when the person allowed this. */
  readonly id: string;
  /** When they did. */
  readonly since: string;
}

/** The list is there and cannot be understood - so nothing is allowed. */
export class GrantsUnreadable extends Error {}

/**
 * Where the list is, for whoever runs this. Taken from the operating
 * system's record of the user, not from the environment: a variable is the
 * one thing any program can set for the one it starts, and "look for your
 * permissions over here" must not be something an agent can say.
 *
 * On Windows in the profile's own `.mapora`, not AppData: the desktop app
 * keeps the same list (ADR-0033), and the Store package's writes to AppData
 * land in a folder of its own that this would never see (ADR-0030).
 */
export function profileGrantsFile(): string {
  const home = userInfo().homedir;
  return process.platform === 'win32'
    ? join(home, '.mapora', 'agents.json')
    : join(home, '.config', 'mapora', 'agents.json');
}

/** One spelling of a folder for every way of reaching it: short names, links, another case. */
export function canonical(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync.native(full);
  } catch {
    return full;
  }
}

export function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** The list, or nothing when there is no file yet. Throws when there is one that is not a list. */
export function readGrants(file: string): readonly Grant[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return [];
    throw new GrantsUnreadable(`${file} could not be read: ${String(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new GrantsUnreadable(`${file} is not JSON`);
  }
  const direct = (raw as { direct?: unknown } | null)?.direct;
  if ((raw as { version?: unknown } | null)?.version !== 1 || !Array.isArray(direct)) {
    throw new GrantsUnreadable(
      `${file} is not a list of maps this version of Mapora understands`,
    );
  }
  return direct.map((entry: unknown): Grant => {
    const { map, id, since } = (entry ?? {}) as Record<string, unknown>;
    if (typeof map !== 'string' || typeof id !== 'string' || typeof since !== 'string') {
      throw new GrantsUnreadable(
        `${file} has an entry that is not a map, its id and a date`,
      );
    }
    return { map, id, since };
  });
}

function writeWhole(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  // Whole, then into place: a reader never sees half a list.
  const partial = `${file}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(partial, file);
}

function writeGrants(file: string, grants: readonly Grant[]): void {
  writeWhole(file, { version: 1, direct: grants });
}

/** The entry that allows direct writes to the map `id` in the folder `map`, if there is one. */
export function grantFor(file: string, map: string, id: string): Grant | undefined {
  const folder = canonical(map);
  return readGrants(file).find((grant) => samePath(grant.map, folder) && grant.id === id);
}

/** May agents change this map directly? A list that cannot be read allows nothing. */
export function directAllowed(file: string, map: string, id: string): boolean {
  try {
    return grantFor(file, map, id) !== undefined;
  } catch {
    return false;
  }
}

/** Allow direct writes to the map `id` in `map`, in place of anything the list said about that folder. */
export function allowDirect(file: string, map: string, id: string, since: string): void {
  const folder = canonical(map);
  const others = readGrants(file).filter((grant) => !samePath(grant.map, folder));
  writeGrants(file, [...others, { map: folder, id, since }]);
}

/** Take it back for whatever map is in `map`. False when the list did not allow that folder. */
export function revokeDirect(file: string, map: string): boolean {
  const folder = canonical(map);
  const grants = readGrants(file);
  const others = grants.filter((grant) => !samePath(grant.map, folder));
  if (others.length === grants.length) return false;
  writeGrants(file, others);
  return true;
}

// ---- maps agents make (ADR-0034) ----

/**
 * Where the person's say about NEW maps is kept: beside the list, not in it.
 * The desktop app writes the list too, whole, and one built before this
 * would drop a field it does not know - and with it the person's say.
 */
export function newMapsFile(grantsFile: string): string {
  return join(dirname(grantsFile), 'new-maps.json');
}

/**
 * Since when an agent may start a map it makes with direct writes, or
 * undefined when the person has not allowed that. Throws when the file is
 * there and is not understood.
 */
export function newMapsDirectSince(grantsFile: string): string | undefined {
  const file = newMapsFile(grantsFile);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw new GrantsUnreadable(`${file} could not be read: ${String(error)}`);
  }
  let raw: { version?: unknown; direct?: unknown; since?: unknown } | null;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, '')) as typeof raw;
  } catch {
    throw new GrantsUnreadable(`${file} is not JSON`);
  }
  if (raw?.version !== 1 || raw.direct !== true || typeof raw.since !== 'string') {
    throw new GrantsUnreadable(
      `${file} is not something this version of Mapora understands`,
    );
  }
  return raw.since;
}

export function allowNewMapsDirect(grantsFile: string, since: string): void {
  writeWhole(newMapsFile(grantsFile), { version: 1, direct: true, since });
}

/** Take it back. Works on a file that cannot be read, too: no is always allowed. */
export function revokeNewMapsDirect(grantsFile: string): void {
  rmSync(newMapsFile(grantsFile), { force: true });
}

// ---- maps read through links (ADR-0037) ----

/** A map: the folder it is in, and which one it is. */
export interface MapRef {
  readonly map: string;
  readonly id: string;
}

/** Agents working on `from` may read `to`. */
export interface LinkedGrant {
  readonly from: string;
  readonly fromId: string;
  readonly to: string;
  readonly toId: string;
  readonly since: string;
}

/** Beside the list, for the reason `newMapsFile` is. */
export function linkedMapsFile(grantsFile: string): string {
  return join(dirname(grantsFile), 'linked-maps.json');
}

function readLinked(grantsFile: string): readonly LinkedGrant[] {
  const file = linkedMapsFile(grantsFile);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return [];
    throw new GrantsUnreadable(`${file} could not be read: ${String(error)}`);
  }
  let raw: { version?: unknown; read?: unknown } | null;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, '')) as typeof raw;
  } catch {
    throw new GrantsUnreadable(`${file} is not JSON`);
  }
  const keys = ['from', 'fromId', 'to', 'toId', 'since'] as const;
  if (
    raw?.version !== 1 ||
    !Array.isArray(raw.read) ||
    !raw.read.every((entry: unknown) =>
      keys.every(
        (key) => typeof (entry as Record<string, unknown> | null)?.[key] === 'string',
      ),
    )
  ) {
    throw new GrantsUnreadable(
      `${file} is not something this version of Mapora understands`,
    );
  }
  return raw.read as readonly LinkedGrant[];
}

/** The maps agents on `from` may read. Throws when the list cannot be read. */
export function linkedGrants(grantsFile: string, from: MapRef): readonly LinkedGrant[] {
  const folder = canonical(from.map);
  return readLinked(grantsFile).filter(
    (grant) => samePath(grant.from, folder) && grant.fromId === from.id,
  );
}

/** May agents on `from` read `to`? A list that cannot be read allows nothing. */
export function linkedAllowed(grantsFile: string, from: MapRef, to: MapRef): boolean {
  try {
    const folder = canonical(to.map);
    return linkedGrants(grantsFile, from).some(
      (grant) => samePath(grant.to, folder) && grant.toId === to.id,
    );
  } catch {
    return false;
  }
}

/** Allow `to`, and nothing else, for agents on `from`: in place of all the list said about that folder. */
export function allowLinked(
  grantsFile: string,
  from: MapRef,
  to: readonly MapRef[],
  since: string,
): void {
  const folder = canonical(from.map);
  const others = readLinked(grantsFile).filter((grant) => !samePath(grant.from, folder));
  writeWhole(linkedMapsFile(grantsFile), {
    version: 1,
    read: [
      ...others,
      ...to.map(({ map, id }): LinkedGrant => ({
        from: folder,
        fromId: from.id,
        to: canonical(map),
        toId: id,
        since,
      })),
    ],
  });
}

/** Take it back for whatever map is in `map`. False when there was nothing to take back. */
export function revokeLinked(grantsFile: string, map: string): boolean {
  const folder = canonical(map);
  const all = readLinked(grantsFile);
  const others = all.filter((grant) => !samePath(grant.from, folder));
  if (others.length === all.length) return false;
  writeWhole(linkedMapsFile(grantsFile), { version: 1, read: others });
  return true;
}

// ---- maps agents may know of (ADR-0038) ----

/** A map the person lets agents know of: where, which one, and what they say of it. */
export interface KnownEntry extends MapRef {
  readonly about?: string;
  /** The agent that made it, when it came on the list that way and the person has not picked it since. */
  readonly madeBy?: string;
  readonly since: string;
}

/** The whole of that file: the maps, and whether one an agent makes joins them. */
interface KnownFile {
  readonly known: readonly KnownEntry[];
  /** Since when it does. Absent when the person has not said so. */
  readonly newMapsSince?: string;
}

/** Beside the list, for the reason `newMapsFile` is. */
export function knownMapsFile(grantsFile: string): string {
  return join(dirname(grantsFile), 'known-maps.json');
}

function readKnownFile(grantsFile: string): KnownFile {
  const file = knownMapsFile(grantsFile);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return { known: [] };
    throw new GrantsUnreadable(`${file} could not be read: ${String(error)}`);
  }
  let raw: { version?: unknown; known?: unknown; newMapsSince?: unknown } | null;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, '')) as typeof raw;
  } catch {
    throw new GrantsUnreadable(`${file} is not JSON`);
  }
  const isEntry = (entry: unknown): entry is KnownEntry => {
    const e = (entry ?? {}) as Record<string, unknown>;
    return (
      ['map', 'id', 'since'].every((key) => typeof e[key] === 'string') &&
      ['about', 'madeBy'].every(
        (key) => e[key] === undefined || typeof e[key] === 'string',
      )
    );
  };
  const since = raw?.newMapsSince;
  if (
    raw?.version !== 1 ||
    !Array.isArray(raw.known) ||
    !raw.known.every(isEntry) ||
    (since !== undefined && typeof since !== 'string')
  ) {
    throw new GrantsUnreadable(
      `${file} is not something this version of Mapora understands`,
    );
  }
  return { known: raw.known, ...(since !== undefined ? { newMapsSince: since } : {}) };
}

/** The maps on it. Throws when it is there and is not understood. */
export function readKnownMaps(grantsFile: string): readonly KnownEntry[] {
  return readKnownFile(grantsFile).known;
}

/** Put `known` in place of the maps on it. What was said of new maps stays. */
export function writeKnownMaps(grantsFile: string, known: readonly KnownEntry[]): void {
  writeWhole(knownMapsFile(grantsFile), {
    version: 1,
    ...readKnownFile(grantsFile),
    known,
  });
}

/** Since when a map an agent makes joins the list, or undefined when it does not. */
export function newMapsKnownSince(grantsFile: string): string | undefined {
  return readKnownFile(grantsFile).newMapsSince;
}

/** Say from `since` on that it does, or with undefined that it does not. The list stays as it is. */
export function setNewMapsKnown(grantsFile: string, since: string | undefined): void {
  const { known } = readKnownFile(grantsFile);
  writeWhole(knownMapsFile(grantsFile), {
    version: 1,
    ...(since !== undefined ? { newMapsSince: since } : {}),
    known,
  });
}

/** Empties the list, and takes back what was said of new maps: else it would fill again. */
export function forgetKnownMaps(grantsFile: string): void {
  rmSync(knownMapsFile(grantsFile), { force: true });
}
