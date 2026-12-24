/**
 * The rules for a topic's sources, in code - for the invariant, for a
 * proposal, and for whatever goes to read the file. The schema says the
 * same. See ADR-0035.
 *
 * A path here names a file in the project and is only ever read to see
 * whether it changed. It comes out of a map someone may have sent, so it is
 * held to what a file in a folder can be called: no way up, no drive, no
 * device, no stream. Whether it leads out of the project by a link on disk is
 * for whoever reads it to check - a path cannot say.
 */
import type { TopicSource } from '@mapora/schema';
import { isFileName } from './topic-files.ts';

/** Most sources one topic may name. More is a topic about too much. */
export const MAX_SOURCES = 50;
const MAX_PATH = 1024;

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Why `path` cannot name a file of the project, or `undefined` when it can. */
export function sourcePathProblem(path: unknown): string | undefined {
  if (typeof path !== 'string' || path === '') return 'a source needs a path';
  const said = JSON.stringify(path.length > 80 ? `${path.slice(0, 80)}...` : path);
  if (path.length > MAX_PATH)
    return `the path ${said} is longer than ${MAX_PATH} characters`;
  if (/[\\:*?"<>|\x00-\x1f\x7f]/.test(path))
    return `${said} is not a path from the project's folder, with forward slashes`;
  if (path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    return `${said} is not a plain path from the project's folder`;
  }
  return undefined;
}

/** Why `sources` cannot be a topic's, or `undefined` when they can. */
export function sourcesProblem(sources: unknown): string | undefined {
  if (!Array.isArray(sources) || sources.length === 0)
    return 'sources must be a list with a file in it';
  if (sources.length > MAX_SOURCES)
    return `a topic may have at most ${MAX_SOURCES} sources`;
  const seen = new Set<string>();
  for (const source of sources as readonly unknown[]) {
    if (typeof source !== 'object' || source === null || Array.isArray(source))
      return 'a source must be an object';
    const { path, sha256, checkedAt, ...extra } = source as Partial<TopicSource> &
      Record<string, unknown>;
    const wrong = sourcePathProblem(path);
    if (wrong !== undefined) return wrong;
    if (Object.keys(extra).length > 0)
      return `a source cannot carry ${Object.keys(extra)[0]}`;
    if (typeof sha256 !== 'string' || !isFileName(sha256))
      return `${path} has no SHA-256`;
    if (typeof checkedAt !== 'string' || !INSTANT.test(checkedAt))
      return `${path} does not say when it was checked`;
    if (seen.has(path!)) return `${path} is a source twice`;
    seen.add(path!);
  }
  return undefined;
}
