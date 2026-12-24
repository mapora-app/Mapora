/**
 * The browser's file pickers, permissions and launch queue - typed for what
 * this app uses.
 *
 * Chromium's File System Access pickers are not in TypeScript's DOM library,
 * because they are a WICG proposal rather than a W3C standard; the slice this
 * app calls is declared here instead.
 */

interface PickerType {
  readonly description: string;
  readonly accept: Record<string, readonly string[]>;
}

/** Where a picker opens: a well-known folder, or one the page already has. */
type StartIn = string | FileSystemHandle;

interface PickerWindow {
  showOpenFilePicker(options: {
    id?: string;
    types?: readonly PickerType[];
    startIn?: StartIn;
  }): Promise<FileSystemFileHandle[]>;
  showDirectoryPicker(options: {
    id?: string;
    mode?: PermissionMode;
    startIn?: StartIn;
  }): Promise<FileSystemDirectoryHandle>;
}

export type PermissionMode = 'read' | 'readwrite';

interface PermissionHandle {
  queryPermission(descriptor: { mode: PermissionMode }): Promise<PermissionState>;
  requestPermission(descriptor: { mode: PermissionMode }): Promise<PermissionState>;
}

/** Looked up when called, not on import, so this module loads in Node for tests. */
const picker = (): PickerWindow => window as unknown as PickerWindow;

export function supported(): boolean {
  return 'showOpenFilePicker' in window && 'showDirectoryPicker' in window;
}

function errorName(error: unknown): unknown {
  return (error as { name?: unknown } | null)?.name;
}

/**
 * A picker that was refused rather than cancelled.
 *
 * Some windows report a picker they never showed as an `AbortError` - the
 * very error a user's Cancel raises. The Claude desktop app's built-in
 * browser does: measured, 43 ms after the click, with no dialog. Treated as a
 * cancel, that was a button that silently did nothing.
 */
export class PickerRefused extends Error {
  constructor() {
    super(
      'This window did not show a file picker - it does not allow them. ' +
        'Open Mapora in Microsoft Edge or Google Chrome to open and save maps.',
    );
    this.name = 'PickerRefused';
  }
}

/**
 * Sooner than this, an abort was not a person. A picker takes longer than
 * that to appear, let alone to be read and cancelled.
 */
const HUMAN_CANCEL_MS = 250;

/**
 * `null` when the user closes the picker. One "closed" faster than anyone
 * could is `PickerRefused`; any other failure is real.
 */
export async function unlessCancelled<T>(
  pick: () => Promise<T>,
  now: () => number = () => performance.now(),
): Promise<T | null> {
  const asked = now();
  try {
    return await pick();
  } catch (error) {
    if (errorName(error) !== 'AbortError') throw error;
    if (now() - asked < HUMAN_CANCEL_MS) throw new PickerRefused();
    return null;
  }
}

export async function pickMmap(
  startIn: StartIn = 'documents',
  id = 'mapora-mmap',
): Promise<FileSystemFileHandle | null> {
  const picked = await unlessCancelled(() =>
    picker().showOpenFilePicker({
      // An id makes Edge remember the folder per purpose, so the next pick
      // starts where the last .mmap came from.
      id,
      startIn,
      types: [
        {
          description: 'MindManager map',
          accept: { 'application/x-mindmanager': ['.mmap'] },
        },
      ],
    }),
  );
  return picked?.[0] ?? null;
}

/** A folder, with permission to change it - the save protocol writes there. */
export function pickFolder(
  id: string,
  startIn: StartIn = 'documents',
): Promise<FileSystemDirectoryHandle | null> {
  return unlessCancelled(() =>
    picker().showDirectoryPicker({ id, mode: 'readwrite', startIn }),
  );
}

/**
 * Make sure this page may use `handle` again, asking if not.
 *
 * A remembered handle comes back without its permission on a new visit
 * unless the user chose "allow on every visit". Asking needs a user gesture,
 * so this is called from a click, never at start-up.
 */
export async function ensurePermission(
  handle: FileSystemHandle,
  mode: PermissionMode,
): Promise<boolean> {
  const asked = handle as unknown as PermissionHandle;
  if ((await asked.queryPermission({ mode })) === 'granted') return true;
  return (await asked.requestPermission({ mode })) === 'granted';
}

/**
 * A folder name Windows accepts, from a map's title: no reserved characters,
 * no trailing dot or space, not empty, not absurdly long.
 */
export function folderBaseName(title: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 80)
    .trim();
  return cleaned === '' ? 'Map' : cleaned;
}

/**
 * A NEW `<base>.mapora` folder in `parent` - or `<base> (2).mapora` and so
 * on. Saving never lands in a folder that already holds something: "Save as"
 * replacing a map the user did not name would be the worst possible surprise.
 */
export async function newMapFolder(
  parent: FileSystemDirectoryHandle,
  base: string,
): Promise<FileSystemDirectoryHandle> {
  for (let n = 1; n <= 99; n++) {
    const name = n === 1 ? `${base}.mapora` : `${base} (${n}).mapora`;
    try {
      await parent.getDirectoryHandle(name);
      continue; // taken
    } catch (error) {
      const kind = errorName(error);
      if (kind === 'TypeMismatchError') continue; // a file has that name
      if (kind !== 'NotFoundError') throw error;
      return parent.getDirectoryHandle(name, { create: true });
    }
  }
  throw new Error(`no free folder name for "${base}" in ${parent.name}`);
}

/** A Mapora map folder has a meta.json; anything else is not one. */
export async function isMapFolder(dir: FileSystemDirectoryHandle): Promise<boolean> {
  try {
    await dir.getFileHandle('meta.json');
    return true;
  } catch {
    return false;
  }
}

interface LaunchParams {
  readonly files: readonly FileSystemHandle[];
}

/**
 * Maps handed to the installed app - double-clicked in Explorer, or "Open
 * with". The manifest's `file_handlers` makes Edge send them here.
 */
export function onLaunch(open: (file: FileSystemFileHandle) => void): void {
  const queue = (
    window as unknown as {
      launchQueue?: { setConsumer(consumer: (params: LaunchParams) => void): void };
    }
  ).launchQueue;
  queue?.setConsumer((params) => {
    const file = params.files.find((h): h is FileSystemFileHandle => h.kind === 'file');
    if (file !== undefined) open(file);
  });
}
