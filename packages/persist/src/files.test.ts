import { describe, expect, it } from 'vitest';
import { ensureFiles, getFile, putFile, sha256Hex, storedFiles } from './files.ts';
import { MemoryStore, type FileStore } from './store.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

describe("a map's files", () => {
  it('are named by the SHA-256 of their bytes', async () => {
    // The well-known digest of "abc".
    expect(await sha256Hex(bytes('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('go in once, and come back as they went in', async () => {
    const store = new MemoryStore();
    const name = await putFile(store, bytes('picture'));
    expect(await putFile(store, bytes('picture'))).toBe(name);
    expect(store.paths()).toEqual([`assets/${name}`]);
    expect(new TextDecoder().decode(await getFile(store, name))).toBe('picture');
  });

  it('are missing, not shown, when the bytes do not match the name', async () => {
    const store = new MemoryStore();
    const name = await putFile(store, bytes('picture'));
    await store.write(`assets/${name}`, bytes('something else'));
    expect(await getFile(store, name)).toBeUndefined();
  });

  it('are written again when added again over a copy that was changed', async () => {
    const store = new MemoryStore();
    const name = await putFile(store, bytes('picture'));
    await store.write(`assets/${name}`, bytes('something else'));
    expect(await putFile(store, bytes('picture'))).toBe(name);
    expect(new TextDecoder().decode(await getFile(store, name))).toBe('picture');
  });

  it('are read only by a name that is a hash - never a path', async () => {
    const store = new MemoryStore();
    await store.write('document.json', bytes('{}'));
    await expect(getFile(store, '../document.json')).rejects.toThrow('not a file name');
    await expect(getFile(store, 'A'.repeat(64))).rejects.toThrow('not a file name');
  });

  it('never appear under their name half-written', async () => {
    const store = new MemoryStore();
    const writes: string[] = [];
    const watched: FileStore = {
      read: (path) => store.read(path),
      write: (path, b) => {
        writes.push(path);
        return store.write(path, b);
      },
      rename: (from, to) => store.rename(from, to),
      remove: (path) => store.remove(path),
      list: (dir) => store.list(dir),
      syncDir: (dir) => store.syncDir(dir),
    };
    const name = await putFile(watched, bytes('picture'));
    expect(writes).toEqual([`assets/.tmp-${name}`]);
    expect(await storedFiles(store)).toEqual(new Set([name]));
  });

  it('a save makes sure of, from wherever they were', async () => {
    const before = new MemoryStore();
    const kept = await putFile(before, bytes('from the old folder'));
    const pending = new Map([
      [await sha256Hex(bytes('not saved yet')), bytes('not saved yet')],
    ]);
    const [added] = pending.keys();
    const gone = 'f'.repeat(64);

    const after = new MemoryStore();
    const missing = await ensureFiles(
      after,
      [kept, added!, gone],
      async (name) => pending.get(name) ?? (await getFile(before, name)),
    );
    expect(missing).toEqual([gone]);
    expect(await storedFiles(after)).toEqual(new Set([kept, added]));
  });

  it('a save will not take from a source that hands back other bytes', async () => {
    const store = new MemoryStore();
    const name = await sha256Hex(bytes('real'));
    const missing = await ensureFiles(store, [name], () =>
      Promise.resolve(bytes('fake')),
    );
    expect(missing).toEqual([name]);
    expect(await storedFiles(store)).toEqual(new Set());
  });
});
