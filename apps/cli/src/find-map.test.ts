import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findMap } from './find-map.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A project folder holding the given folders, `x.mapora/` for a map. */
function project(...folders: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'mapora-find-'));
  made.push(dir);
  for (const folder of folders) mkdirSync(join(dir, folder), { recursive: true });
  return dir;
}

describe('the map mapora mcp serves when none is named', () => {
  it('is the one in the folder, or in its docs folder', () => {
    const here = project('Plan.mapora', 'src');
    expect(findMap(here)).toEqual({ kind: 'found', map: join(here, 'Plan.mapora') });
    const docs = project('docs/Project.mapora');
    expect(findMap(docs)).toEqual({
      kind: 'found',
      map: join(docs, 'docs', 'Project.mapora'),
    });
  });

  it('is the folder itself when it is a map', () => {
    const map = join(project('Started.mapora'), 'Started.mapora');
    expect(findMap(map)).toEqual({ kind: 'found', map });
  });

  it("is nobody's guess between two - wherever they are", () => {
    const here = project('a.mapora', 'docs/b.mapora');
    expect(findMap(here)).toEqual({
      kind: 'several',
      maps: [join(here, 'a.mapora'), join(here, 'docs', 'b.mapora')],
    });
  });

  it('is never a map further up: a project without one has none', () => {
    const outer = project('Personal.mapora', 'repo/src');
    expect(findMap(join(outer, 'repo'))).toEqual({ kind: 'none', skipped: [] });
    expect(findMap(join(outer, 'repo', 'src'))).toMatchObject({ kind: 'none' });
  });

  it('is never a file, nor a folder deeper than docs', () => {
    const here = project('notes/Deep.mapora', 'docs/more/Deeper.mapora');
    writeFileSync(join(here, 'Fake.mapora'), 'not a folder');
    expect(findMap(here)).toEqual({ kind: 'none', skipped: [] });
  });

  /** A cloned repository's link could point at any map, an allowed one among them. */
  it('is never a link, and says so, even with the link the only candidate', () => {
    const elsewhere = project('Personal.mapora');
    const repo = project('docs');
    symlinkSync(
      join(elsewhere, 'Personal.mapora'),
      join(repo, 'docs', 'Linked.mapora'),
      'junction',
    );
    expect(findMap(repo)).toEqual({
      kind: 'none',
      skipped: [join(repo, 'docs', 'Linked.mapora')],
    });
  });

  it('does not follow a docs folder that is a link', () => {
    const elsewhere = project('Personal.mapora');
    const repo = project();
    symlinkSync(elsewhere, join(repo, 'docs'), 'junction');
    expect(findMap(repo)).toEqual({ kind: 'none', skipped: [] });
  });
});
