/**
 * The files of the project a map is about, asked one thing: what one holds
 * now, as a hash (ADR-0035). Nothing here gives out a file's contents.
 *
 * A path comes from an agent or out of a map, and a map may have come from
 * anyone. So it is held to a file inside the project's folder - by its
 * spelling (`sourcePathProblem`), and again once every link in it has been
 * followed, since a cloned repository can hold a link to anywhere.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { sourcePathProblem } from '@mapora/core';
import type { FileState, ProjectFiles } from '@mapora/agent';
import { canonical } from './grants.ts';
import { isProject } from './find-map.ts';

/** Bigger than this is data, not something a topic was written from. */
const MAX_BYTES = 32 * 1024 * 1024;

/**
 * The project a map belongs to: the repository its folder is in, or else the
 * folder it is in - over a `docs` folder, the one that holds that. Worked out
 * from where the map is, so whoever opens it, from wherever, gets one answer.
 * Undefined where that is a whole drive or the person's own folder.
 */
export function projectOf(map: string, home?: string): string | undefined {
  const holder = dirname(canonical(map));
  for (let at = holder; isProject(at, home); at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return at;
  }
  const folder = basename(holder).toLowerCase() === 'docs' ? dirname(holder) : holder;
  return isProject(folder, home) ? folder : undefined;
}

/**
 * Files that hold secrets, or that are not anybody's writing. A hash of a
 * short secret, in a map that may be shared, is a way to guess it.
 */
function unsuitable(path: string): string | undefined {
  const parts = path.toLowerCase().split('/');
  const name = parts.at(-1)!;
  if (parts.includes('.git')) return "it is the repository's own bookkeeping";
  if (parts.some((part) => part.endsWith('.mapora'))) return 'it is part of a map';
  if (
    (/^\.env(\.|$)/.test(name) && !/\.(example|sample|template)$/.test(name)) ||
    /\.(pem|key|pfx|p12)$/.test(name)
  ) {
    return 'files like it hold secrets';
  }
  return undefined;
}

/** SHA-256 with CRLF read as LF: git gives the same file either way, by the machine's settings. */
export function hashOf(bytes: Buffer): string {
  const hash = createHash('sha256');
  let from = 0;
  for (let at = bytes.indexOf('\r\n'); at >= 0; at = bytes.indexOf('\r\n', at + 1)) {
    hash.update(bytes.subarray(from, at));
    from = at + 1;
  }
  return hash.update(bytes.subarray(from)).digest('hex');
}

export function projectFiles(root: string): ProjectFiles {
  const unreadable = (why: string): FileState => ({ kind: 'unreadable', why });
  return {
    async state(path) {
      if (sourcePathProblem(path) !== undefined)
        return unreadable('it is not a path in the project');
      let real: string;
      try {
        real = await realpath(join(root, ...path.split('/')));
        const inside = relative(await realpath(root), real);
        if (
          inside === '' ||
          inside === '..' ||
          inside.startsWith(`..${sep}`) ||
          isAbsolute(inside)
        ) {
          return unreadable('it leads out of the project');
        }
        // By where it really is: a link, or another spelling, is no way round.
        const never = unsuitable(inside.split(sep).join('/'));
        if (never !== undefined) return unreadable(never);
      } catch (error) {
        const code = (error as { code?: string }).code;
        return code === 'ENOENT' || code === 'ENOTDIR'
          ? { kind: 'missing' }
          : unreadable('it could not be read');
      }
      try {
        // Asked before opening: opening a pipe waits for someone to write to it.
        if (!(await stat(real)).isFile()) return unreadable('it is not a file');
        const file = await open(real, 'r');
        try {
          if ((await file.stat()).size > MAX_BYTES)
            return unreadable(`it is larger than ${MAX_BYTES / 1024 / 1024} MB`);
          return { kind: 'file', sha256: hashOf(await file.readFile()) };
        } finally {
          await file.close();
        }
      } catch {
        return unreadable('it could not be read');
      }
    },
  };
}
