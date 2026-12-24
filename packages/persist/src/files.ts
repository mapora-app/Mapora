/**
 * A map's images and attachments: files in the container's `assets/`, each
 * named by the SHA-256 of its bytes. See ADR-0020.
 *
 * Outside the commit protocol, and safe there, because a file is only ever
 * ADDED: it goes in under a temporary name and is renamed into place, so its
 * real name never appears without all of its bytes, and nothing that refers to
 * it is saved until it is there. Every read is checked against the name, and
 * a file that does not match is missing, not shown.
 */
import type { FileStore } from './store.ts';

export const FILES_DIR = 'assets';

const SHA256_HEX = /^[0-9a-f]{64}$/;
const TMP_MARKER = '.tmp-';

/** The lowercase hex SHA-256 of `bytes` - a file's name in `assets/`. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function pathOf(sha256: string): string {
  // Never a path built from anything but 64 hex digits: the name comes from a
  // document, and a document can come from anyone.
  if (!SHA256_HEX.test(sha256))
    throw new Error(`not a file name: ${JSON.stringify(sha256)}`);
  return `${FILES_DIR}/${sha256}`;
}

/** The files `assets/` holds now, by name; temporary ones left by a crash are not among them. */
export async function storedFiles(store: FileStore): Promise<ReadonlySet<string>> {
  const names = await store.list(FILES_DIR);
  return new Set(names.filter((name) => SHA256_HEX.test(name)));
}

/**
 * Put `bytes` in `assets/` and return its name. Once is enough - unless the
 * file under that name is no longer these bytes: a folder can be changed
 * behind the app's back, and a name is only a claim until it is checked.
 * Then it is written again. `known` is for a caller that has just listed
 * the folder and is adding only what was not in it.
 */
export async function putFile(
  store: FileStore,
  bytes: Uint8Array,
  known?: ReadonlySet<string>,
): Promise<string> {
  const sha256 = await sha256Hex(bytes);
  if (known === undefined) {
    if (
      (await storedFiles(store)).has(sha256) &&
      (await getFile(store, sha256)) !== undefined
    ) {
      return sha256;
    }
  } else if (known.has(sha256)) {
    return sha256;
  }
  const tmp = `${FILES_DIR}/${TMP_MARKER}${sha256}`;
  await store.write(tmp, bytes);
  await store.rename(tmp, pathOf(sha256));
  await store.syncDir(FILES_DIR);
  return sha256;
}

/** The bytes named `sha256`, or `undefined` when they are not there - or are not those bytes. */
export async function getFile(
  store: FileStore,
  sha256: string,
): Promise<Uint8Array | undefined> {
  const bytes = await store.read(pathOf(sha256));
  if (bytes === undefined) return undefined;
  return (await sha256Hex(bytes)) === sha256 ? bytes : undefined;
}

/**
 * Make sure `assets/` holds every file in `wanted`, taking the bytes of any it
 * lacks from `source` - files added before the map had a folder, or the
 * folder it was saved in before Save as. Returns the ones nobody had.
 *
 * Run before the document that refers to them is saved: that order is what
 * keeps a saved topic from pointing at nothing.
 */
export async function ensureFiles(
  store: FileStore,
  wanted: Iterable<string>,
  source: (sha256: string) => Promise<Uint8Array | undefined>,
): Promise<string[]> {
  const known = new Set(await storedFiles(store));
  const missing: string[] = [];
  for (const sha256 of wanted) {
    if (known.has(sha256)) continue;
    const bytes = await source(sha256);
    if (bytes === undefined || (await sha256Hex(bytes)) !== sha256) {
      missing.push(sha256);
      continue;
    }
    await putFile(store, bytes, known);
    known.add(sha256);
  }
  return missing;
}
