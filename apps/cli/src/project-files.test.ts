/** Reading a project's files for whether they changed, and nothing outside it (ADR-0035). */
import { afterAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { SharedMap } from '@mapora/agent';
import { apply, type ActorRef, type Instant } from '@mapora/core';
import { NodeFileStore } from '@mapora/persist/node';
import { openForAgent } from './agents.ts';
import { makeMap } from './make-map.ts';
import { hashOf, projectFiles, projectOf } from './project-files.ts';

const CLI = fileURLToPath(new URL('./main.ts', import.meta.url));
const run = promisify(execFile);
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const put = (file: string, text = 'x') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
function folder(): { outer: string; here: string } {
  const outer = realpathSync.native(mkdtempSync(join(tmpdir(), 'mapora-files-')));
  made.push(outer);
  const here = join(outer, 'Garden');
  mkdirSync(here);
  return { outer, here };
}

describe('projectOf', () => {
  it('is the repository the map is in, however deep, and a worktree is one too', () => {
    const { here } = folder();
    mkdirSync(join(here, '.git'));
    mkdirSync(join(here, 'docs', 'maps', 'G.mapora'), { recursive: true });
    expect(projectOf(join(here, 'docs', 'maps', 'G.mapora'))).toBe(here);
    const tree = join(here, 'tree');
    put(join(tree, '.git'), 'gitdir: elsewhere');
    expect(projectOf(join(tree, 'G.mapora'))).toBe(tree);
  });

  it('without a repository is the folder it is in, or the one over docs', () => {
    const { here } = folder();
    expect(projectOf(join(here, 'G.mapora'))).toBe(here);
    expect(projectOf(join(here, 'docs', 'G.mapora'))).toBe(here);
  });

  it("is never a drive or the person's own folder, repository or not", () => {
    const { here } = folder();
    mkdirSync(join(here, '.git'));
    expect(projectOf(join(here, 'G.mapora'), here)).toBeUndefined();
    // Their own `docs`: the folder over it is not a project, and neither is it.
    expect(projectOf(join(here, 'docs', 'G.mapora'), here)).toBeUndefined();
    expect(projectOf(join(here, 'work', 'G.mapora'), here)).toBe(join(here, 'work'));
    expect(projectOf(join(parse(here).root, 'G.mapora'))).toBeUndefined();
  });
});

describe('projectFiles', () => {
  it('hashes a file, the same with either line ending, and tells one that is gone', async () => {
    const { here } = folder();
    put(join(here, 'src', 'a.ts'), 'one\r\ntwo\r\n');
    put(join(here, 'src', 'b.ts'), 'one\ntwo\n');
    put(join(here, 'src', 'c.ts'), 'one\ntwo\n\r');
    const files = projectFiles(here);
    const a = await files.state('src/a.ts');
    expect(a).toEqual({ kind: 'file', sha256: hashOf(Buffer.from('one\ntwo\n')) });
    expect(await files.state('src/b.ts')).toEqual(a);
    expect(await files.state('src/c.ts')).not.toEqual(a);
    expect(await files.state('src/none.ts')).toEqual({ kind: 'missing' });
    expect(await files.state('src/a.ts/deeper')).toEqual({ kind: 'missing' });
  });

  it('refuses a folder, a way out, and files that hold secrets or are not writing', async () => {
    const { outer, here } = folder();
    put(join(outer, 'secret.txt'));
    for (const file of [
      '.git/config',
      '.env',
      '.env.local',
      'keys/server.pem',
      'docs/G.mapora/document.json',
      'src/a.ts',
      '.env.example',
    ]) {
      put(join(here, file));
    }
    const files = projectFiles(here);
    for (const path of [
      'src',
      '../secret.txt',
      'src/../../secret.txt',
      join(outer, 'secret.txt'),
      '.git/config',
      '.GIT/config',
      '.env',
      '.env.local',
      'keys/server.pem',
      'docs/G.mapora/document.json',
      'NUL',
      'src/a.ts:stream',
    ]) {
      expect((await files.state(path)).kind, path).not.toBe('file');
    }
    expect((await files.state('.env.example')).kind).toBe('file');
  });

  it('does not follow a link out of the project, or to what it refuses inside it', async () => {
    const { outer, here } = folder();
    put(join(outer, 'private', 'secret.txt'));
    put(join(here, '.git', 'config'));
    put(join(here, 'src', 'a.ts'));
    // Folder links: a junction needs no right a test lacks on Windows.
    symlinkSync(join(outer, 'private'), join(here, 'out'), 'junction');
    symlinkSync(join(here, '.git'), join(here, 'innocent'), 'junction');
    symlinkSync(join(here, 'src'), join(here, 'same'), 'junction');
    const files = projectFiles(here);
    expect(await files.state('out/secret.txt')).toMatchObject({
      kind: 'unreadable',
      why: 'it leads out of the project',
    });
    expect(await files.state('innocent/config')).toMatchObject({ kind: 'unreadable' });
    expect((await files.state('same/a.ts')).kind).toBe('file');
  });
});

describe('a real map in a real project', () => {
  it('is checked by the tool and by the command, which fails only when something changed', async () => {
    const { outer, here } = folder();
    put(join(here, 'src', 'a.ts'), 'one\n');
    const map = join(here, 'docs', 'Garden.mapora');
    mkdirSync(dirname(map));
    const ctx = {
      actor: 'user:local' as ActorRef,
      at: '2026-12-22T09:00:00.000Z' as Instant,
    };
    await makeMap(map, ctx.actor, ctx.at);
    const grants = join(outer, 'profile', 'agents.json');
    const workspace = await openForAgent(
      map,
      { agent: 'codex', level: 'suggest' },
      grants,
      (a) => a,
    );
    const state = await workspace.files!.state('src/a.ts');
    if (state.kind !== 'file') throw new Error();
    const shared = await SharedMap.open(new NodeFileStore(map));
    const patch = {
      sources: [{ path: 'src/a.ts', sha256: state.sha256, checkedAt: ctx.at }],
    };
    const written = apply(
      shared.document,
      [{ op: 'patchTopic', id: shared.document.root, patch }],
      ctx,
    );
    if (!written.ok) throw new Error(written.error.message);
    await shared.commit(written.document);

    const good = await run('node', [CLI, 'check', map]);
    expect(good.stdout).toMatch(/0 to check, 1 unchanged, 0 without sources/);
    put(join(here, 'src', 'a.ts'), 'two\n');
    const bad = await run('node', [CLI, 'check', map]).catch(
      (e: { code: number; stdout: string }) => e,
    );
    expect(bad).toMatchObject({ code: 1 });
    expect(bad.stdout).toMatch(/changed: src\/a\.ts \(checked 2026-12-22\)/);
  });
});
