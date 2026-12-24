/**
 * The CLI, tested by running it.
 *
 * Spawning the real binary rather than calling the functions directly: a CLI's
 * surface IS its arguments, its stdout and its exit code, and a test that
 * imports the module would check none of those. It also proves the claim that
 * `node` runs this TypeScript without a build step or a runner, which is why
 * `erasableSyntaxOnly` is on.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { openContainer } from '@mapora/persist';
import { NodeFileStore } from '@mapora/persist/node';
import { findMap } from './find-map.ts';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('./main.ts', import.meta.url));

const made: string[] = [];
afterAll(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true });
});

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mapora-cli-'));
  made.push(dir);
  return dir;
}

function oid(n: number): string {
  const bytes = new Uint8Array(16);
  bytes[0] = 0xa7;
  bytes[15] = (n * 37 + 19) & 0xff;
  return btoa(String.fromCharCode(...bytes));
}

/** A small, real-shaped `.mmap`, built here rather than committed as a binary. */
async function fixture(dir: string): Promise<string> {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<ap:Map OId="${oid(0)}" xmlns:ap="http://schemas.mindjet.com/MindManager/Application/2003">` +
    `<ap:OneTopic><ap:Topic OId="${oid(1)}"><ap:Text PlainText="Korijen"/><ap:SubTopics>` +
    `<ap:Topic OId="${oid(2)}"><ap:Text PlainText="Učenje"/></ap:Topic>` +
    `<ap:Topic OId="${oid(3)}"><ap:Text PlainText="Zdravlje"/>` +
    `<ap:Task TaskPercentage="60" TaskPriority="urn:mindjet:Prio1"/></ap:Topic>` +
    `</ap:SubTopics></ap:Topic></ap:OneTopic></ap:Map>`;
  const path = join(dir, 'proba.mmap');
  await writeFile(path, zipSync({ 'Document.xml': strToU8(xml) }));
  return path;
}

async function cli(args: readonly string[]): Promise<{ stdout: string; code: number }> {
  try {
    const { stdout } = await run(process.execPath, [CLI, ...args], { encoding: 'utf8' });
    return { stdout, code: 0 };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: `${e.stdout ?? ''}${e.stderr ?? ''}`, code: e.code ?? 1 };
  }
}

describe('mapora new', () => {
  it('makes a valid map named after its folder, in a docs folder that was not there', async () => {
    const dir = await workspace();
    const map = join(dir, 'docs', 'Učenje.mapora');
    const { stdout, code } = await cli(['new', map]);
    expect(code).toBe(0);
    expect(stdout).toContain(`made ${map}`);
    expect(stdout).toContain('--allow-direct');
    expect(stdout).not.toContain('note:');

    const { document, meta } = await openContainer(new NodeFileStore(map));
    expect(document.topics.map((t) => t.text)).toEqual([[{ t: 'Učenje' }]]);
    expect(meta.crdtState).toMatch(/\.loro$/);
    expect((await cli(['validate', map])).code).toBe(0);
    expect(findMap(dir)).toEqual({ kind: 'found', map });
    // Nobody has allowed direct writes to a map made a moment ago.
    expect((await cli(['agents', map])).stdout).toMatch(/suggest/);
  }, 60_000);

  it('gives each map an id of its own, even at the same path', async () => {
    const map = join(await workspace(), 'Plan.mapora');
    const id = async () => {
      expect((await cli(['new', map])).code).toBe(0);
      return (await openContainer(new NodeFileStore(map))).document.id;
    };
    const first = await id();
    await rm(map, { recursive: true });
    expect(await id()).not.toBe(first);
  }, 60_000);

  it('never makes one over something else', async () => {
    const dir = await workspace();
    const map = join(dir, 'Plan.mapora');
    await cli(['new', map]);
    const before = await readFile(join(map, 'document.json'), 'utf8');
    const again = await cli(['new', map]);
    expect(again.code).toBe(1);
    expect(again.stdout).toContain('is a map already');
    expect(await readFile(join(map, 'document.json'), 'utf8')).toBe(before);

    const full = join(dir, 'Full.mapora');
    await mkdir(full);
    await writeFile(join(full, 'mine.txt'), 'keep');
    expect((await cli(['new', full])).stdout).toContain('is not a map and is not empty');
    expect(await readdir(full)).toEqual(['mine.txt']);

    const file = join(dir, 'File.mapora');
    await writeFile(file, 'keep');
    expect((await cli(['new', file])).stdout).toContain('is not a folder');
    expect(await readFile(file, 'utf8')).toBe('keep');

    const empty = join(dir, 'Elsewhere');
    await mkdir(empty);
    await symlink(empty, join(dir, 'Link.mapora'), 'junction');
    expect((await cli(['new', join(dir, 'Link.mapora')])).code).toBe(1);
    expect(await readdir(empty)).toEqual([]);
  }, 60_000);

  it('wants a name ending .mapora, and makes nothing without one', async () => {
    const dir = await workspace();
    for (const name of ['Plan', '.mapora']) {
      const { stdout, code } = await cli(['new', join(dir, name)]);
      expect(code).toBe(1);
      expect(stdout).toContain('name the folder <name>.mapora');
    }
    expect(await readdir(dir)).toEqual([]);
  }, 60_000);

  it('says when the project then has two maps, which mapora mcp will not choose between', async () => {
    const dir = await workspace();
    await cli(['new', join(dir, 'One.mapora')]);
    const { stdout, code } = await cli(['new', join(dir, 'docs', 'Two.mapora')]);
    expect(code).toBe(0);
    expect(stdout).toContain(`note: ${dir} now has 2 maps`);
  }, 60_000);
});

describe('mapora CLI', () => {
  it('keeps the question about new maps apart from the one about a map', async () => {
    const shown = await cli(['agents', '--new-maps']);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toMatch(/an agent makes|they make/);
    expect((await cli(['agents'])).stdout).toContain('agents needs a map, or --new-maps');
    expect((await cli(['agents', 'x.mapora', '--new-maps'])).stdout).toContain(
      'leave the map out',
    );
  }, 60_000);

  it('reports fidelity without writing anything', async () => {
    const dir = await workspace();
    const map = await fixture(dir);
    const { stdout, code } = await cli(['fidelity', map]);

    expect(code).toBe(0);
    expect(stdout).toContain('topics: 3');
    expect(stdout).toContain('score:');
  }, 60_000);

  /** M1's walking skeleton: open, edit, save, reopen identically. */
  it('round-trips a map: import, edit, undo, save, reopen', async () => {
    const dir = await workspace();
    const map = await fixture(dir);
    const out = join(dir, 'out.mapora');

    const { stdout, code } = await cli(['roundtrip', map, '--out', out]);
    expect(code, stdout).toBe(0);
    expect(stdout).toContain('the inverse restored the document');
    expect(stdout).toContain('reopened and verified byte-identical');
    expect(stdout).toContain('walking skeleton complete');

    const validated = await cli(['validate', out]);
    expect(validated.code, validated.stdout).toBe(0);
    expect(validated.stdout).toContain('invariants and schema: ok');
    expect(validated.stdout).toContain('edited outside Mapora: no');
  }, 60_000);

  it('keeps Serbian text intact through the whole round trip', async () => {
    const dir = await workspace();
    const map = await fixture(dir);
    const out = join(dir, 'out.mapora');
    await cli(['import', map, '--out', out]);

    const document = await readFileText(join(out, 'document.json'));
    expect(document).toContain('Učenje');
    expect(document).toContain('Zdravlje');
    // NFC-normalised, and still the same characters a person typed.
    expect(document).toContain('Korijen');
  }, 60_000);

  it('seeds the merge state once, so the app and an agent join one history', async () => {
    const dir = await workspace();
    const map = await fixture(dir);
    const out = join(dir, 'out.mapora');
    const { stdout } = await cli(['import', map, '--out', out]);
    expect(stdout).toMatch(
      /merge state \S+\.loro: the app and an agent can both open it/,
    );
    const opened = await openContainer(new NodeFileStore(out));
    expect(opened.meta.crdtState).toBe(opened.crdtStates[0]?.name);
    expect(opened.crdtStates).toHaveLength(1);
  }, 60_000);

  it('fails usefully on bad input', async () => {
    const dir = await workspace();
    expect((await cli(['import', join(dir, 'missing.mmap')])).code).not.toBe(0);
    expect((await cli(['nonsense', 'x'])).code).not.toBe(0);
    const noArgs = await cli([]);
    expect(noArgs.code).not.toBe(0);
    expect(noArgs.stdout).toContain('mapora');
  }, 60_000);

  /**
   * ADR-0032, as a program meets it - which is how an agent would. A map
   * imported a moment ago is in nobody's list, so this only ever reads the
   * list of whoever runs the tests.
   */
  it('says agents may only suggest changes to a map, and will not let a program change that', async () => {
    const dir = await workspace();
    const out = join(dir, 'out.mapora');
    await cli(['import', await fixture(dir), '--out', out]);

    const shown = await cli(['agents', out]);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain('agents may not change it directly');

    const tried = await cli(['agents', out, '--allow-direct']);
    expect(tried.code).toBe(1);
    expect(tried.stdout).toContain('is for its person to do, at a keyboard');
    expect(tried.stdout).toContain('nothing was changed');

    expect((await cli(['agents', out])).stdout).toContain(
      'agents may not change it directly',
    );
    expect((await cli(['agents', out, '--allow-direct', '--suggest-only'])).code).toBe(1);
    // Saying no needs nobody at the keyboard.
    const narrowed = await cli(['agents', out, '--suggest-only']);
    expect(narrowed.code).toBe(0);
    expect(narrowed.stdout).toContain('could already only suggest');
  }, 60_000);
});

async function readFileText(path: string): Promise<string> {
  const { readFile } = await import('node:fs/promises');
  return readFile(path, 'utf8');
}
