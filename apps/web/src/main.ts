/**
 * Mapora in the browser - for Edge on Windows, installed as an app.
 *
 * The map, opening and saving are the same code the Tauri shell runs
 * (MapView, MapSession). This file is only what is genuinely about being a
 * web app: the browser's pickers, folders it may write to, a recent list
 * kept as handles, maps handed over by Explorer, and working offline.
 *
 * What it gives up against the Tauri store - a save cannot be flushed to
 * disk - is written up in packages/persist/src/browser-store.ts and in
 * docs/08-quality-gates.md, gate 5.
 *
 * AGPL-3.0-only. See docs/06-licensing.md.
 */
import '@mapora/ui/chrome.css';
import viewerScript from 'virtual:mapora-viewer';
import {
  isContainerName,
  linkKind,
  relativeMapLink,
  resolveMapLink,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type TopicId,
} from '@mapora/core';
import { loroFactory, randomPeer } from '@mapora/crdt';
import { BrowserFileStore, type FileStore } from '@mapora/persist';
import {
  ContextMenu,
  FindBar,
  GanttView,
  MapCommands,
  NotesPane,
  SuggestionsPane,
  TodayPane,
  FilterBar,
  arrivals,
  MapSession,
  MapView,
  Toolbar,
  TopicPanel,
  blankMap,
  noticeBar,
  randomRelationId,
  readLinkedMap,
  randomTopicId,
  statusHtml,
  todayLocal,
  type MapViewStatus,
  type SaveTarget,
} from '@mapora/ui';
import { EXAMPLE_NAME, exampleMap } from './example.ts';
import {
  PickerRefused,
  ensurePermission,
  folderBaseName,
  isMapFolder,
  newMapFolder,
  onLaunch,
  pickFolder,
  pickMmap,
  supported,
} from './files.ts';
import {
  forget,
  listRecent,
  remember,
  rememberMapsFolder,
  storedMapsFolder,
  type RecentEntry,
} from './recent.ts';

const ACTOR = 'user:local' as ActorRef;
// This window's own: an agent, another window or the other machine writing
// the same map each needs one of its own, or their changes collide.
const PEER = randomPeer();

const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
const statusEl = document.querySelector<HTMLDivElement>('#status')!;
const titleEl = document.querySelector<HTMLDivElement>('#title')!;
const noticeEl = document.querySelector<HTMLDivElement>('#notice')!;
const recentEl = document.querySelector<HTMLDetailsElement>('#recent')!;
const recentList = document.querySelector<HTMLDivElement>('#recent-list')!;
const welcomeEl = document.querySelector<HTMLDivElement>('#welcome')!;
const backButton = document.querySelector<HTMLButtonElement>('#back')!;

const now = (): Instant => new Date().toISOString() as Instant;

const notice = noticeBar(noticeEl);

/**
 * False until `view` and `session` exist. MapView reports its status from
 * inside its own constructor, and the title reads both - touching either
 * before its `const` is assigned throws, which crashed start-up.
 */
let ready = false;

const starter = blankMap(ACTOR, now());
const view = new MapView({
  canvas,
  host: { actor: ACTOR, mintId: randomTopicId, mintRelationId: randomRelationId, now },
  document: starter,
  crdt: loroFactory.fromDocument(PEER, starter),
  onStatus: showStatus,
  // What a sync or an agent saved, said once it is in. ADR-0027.
  onAbsorbed: (before, after) => {
    const said = arrivals(before, after, ACTOR);
    if (said !== undefined) notice(said, 'info');
  },
  onChange: () => {
    renderTitle();
    session.changed();
  },
  onFollowLink: (href, from, focus) => guarded(() => followLink(href, from, focus))(),
  // Pictures and attachments live with the map - the session keeps them.
  files: {
    add: (bytes): Promise<string> => session.addFile(bytes),
    read: (name): Promise<Uint8Array | undefined> => session.readFile(name),
  },
  onAttachments: () => {
    commands.showPanel(true);
    panel.revealAttachments();
  },
  onRefused: (reasons) => notice(reasons.join(' '), 'warn'),
  loadLinked: (href) =>
    loadLinked(href).catch((error: unknown) => {
      notice(
        error instanceof PickerRefused
          ? error.message
          : `That did not work: ${String(error)}`,
        'warn',
      );
      return undefined;
    }),
});

// The selected topic's details, beside the map - choosing a map to link to
// with this page's pickers.
const panel = new TopicPanel(document.querySelector<HTMLElement>('#panel')!, view, {
  chooseMap: (kind) =>
    chooseLinkTarget(kind).catch((error: unknown) => {
      notice(
        error instanceof PickerRefused
          ? error.message
          : `That did not work: ${String(error)}`,
        'warn',
      );
      return undefined;
    }),
});

// Ctrl+F, over the map.
const find = new FindBar(document.querySelector<HTMLElement>('#find')!, view);
find.bindKeys(window);

// The selected topic's note, beside the map - with the details panel or without.
const notes = new NotesPane(document.querySelector<HTMLElement>('#notes')!, view);

// Which topics the map shows, and views saved by name - ADR-0028.
const filterBar = new FilterBar(document.querySelector<HTMLElement>('#filter')!, view);

// What agents suggest, to accept or reject part by part - ADR-0026.
const suggestions = new SuggestionsPane(
  document.querySelector<HTMLElement>('#suggestions')!,
  view,
  (text) => notice(text, 'info'),
);

// What the map has on today - tasks due, habits, time - to tick from one place.
const today = new TodayPane(document.querySelector<HTMLElement>('#today')!, view);

// The same map as a timeline, in the map's place when asked for.
const gantt = new GanttView(document.querySelector<HTMLCanvasElement>('#gantt')!, view, {
  title: () => session.name,
  notice: (text) => notice(text, 'warn'),
});

// Every command once - for the toolbar, the right-click menu, the keys that
// work from anywhere in the window, and the shortcuts sheet.
const commands = new MapCommands({
  view,
  panel,
  find,
  gantt,
  notes,
  suggestions,
  today,
  filter: filterBar,
  notice,
  fileKeys: [
    { keys: ['Ctrl+S'], does: 'Save' },
    { keys: ['Ctrl+Shift+S'], does: 'Save as a new map folder' },
    { keys: ['Ctrl+O'], does: 'Open a MindManager map' },
  ],
  mapName: () => session.name,
  viewerScript,
});
commands.bindKeys(window);
new ContextMenu(canvas, commands);
const toolbar = new Toolbar(document.querySelector<HTMLElement>('#toolbar')!, commands);

const session = new MapSession({
  view,
  peer: PEER,
  now,
  notice,
  onTitle: () => renderTitle(),
  // A note still being typed is part of what a save must write.
  commitPending: () => notes.flush(),
});

// What an agent or another window saved to this map, taken in while it is in
// view - every few seconds, and on coming back to it. ADR-0021.
const CHANGES_EVERY_MS = 3000;
const lookForChanges = (): void => {
  if (document.visibilityState === 'visible') void session.checkForChanges();
};
setInterval(lookForChanges, CHANGES_EVERY_MS);
window.addEventListener('focus', lookForChanges);

function renderTitle(): void {
  const mark = view.dirty ? ' •' : '';
  titleEl.textContent = `${session.name}${mark}`;
  // An imported map's report - what came across, what did not - on hover.
  titleEl.title = session.importReport ?? '';
  document.title = `${session.name}${mark} — Mapora`;
}

function showStatus(status: MapViewStatus): void {
  statusEl.innerHTML = statusHtml(status);
  if (!ready) return;
  // Gone for good once there is anything else to look at.
  if (view.document !== starter) welcomeEl.remove();
  renderTitle();
  panel.update();
  today.update();
  toolbar.update(status);
  notes.update();
  suggestions.update();
  filterBar.update();
  gantt.refresh();
}

/** The folder behind each store this page made, for the recent list. */
const folders = new WeakMap<FileStore, FileSystemDirectoryHandle>();

function storeFor(folder: FileSystemDirectoryHandle): BrowserFileStore {
  const store = new BrowserFileStore(folder);
  folders.set(store, folder);
  return store;
}

/** Every action reports its own failure instead of dying in the console. */
function guarded(action: () => Promise<void>): () => void {
  return () => {
    void action()
      .catch((error: unknown) =>
        notice(
          // Already a sentence for the user, and the fix is not here.
          error instanceof PickerRefused
            ? error.message
            : `That did not work: ${String(error)}`,
          'warn',
        ),
      )
      .finally(() => view.focus());
  };
}

function discardChanges(): boolean {
  notes.flush(); // a note half-typed is a change too
  return (
    !view.dirty || window.confirm(`Discard the unsaved changes to "${session.name}"?`)
  );
}

// ---- opening ----

/** Where a map lives: its folder, or the .mmap it was imported from. */
type Place =
  | { readonly kind: 'container'; readonly handle: FileSystemDirectoryHandle }
  | { readonly kind: 'mmap'; readonly handle: FileSystemFileHandle };

/**
 * Where the open map lives - what its links are followed from, and where
 * Back returns to. Undefined for a new map that was never saved.
 */
let here: Place | undefined;

/** A new, empty map. Nowhere to save it yet: its first save asks. */
function newMap(): void {
  if (!discardChanges()) return;
  session.newMap(blankMap(ACTOR, now()));
  here = undefined;
}

/** The example, in place of the open map. A new map in every other way. */
function openExample(): void {
  if (!discardChanges()) return;
  session.newMap(exampleMap(ACTOR, now(), todayLocal()), EXAMPLE_NAME);
  here = undefined;
}

async function openMmapFile(handle: FileSystemFileHandle): Promise<boolean> {
  if (!discardChanges()) return false;
  const file = await handle.getFile();
  // No save target: a page cannot write beside a file it was only shown, so
  // the first save asks for a folder.
  session.importMmap(new Uint8Array(await file.arrayBuffer()), file.name);
  here = { kind: 'mmap', handle };
  await remember('mmap', handle);
  return true;
}

async function openMapFolder(handle: FileSystemDirectoryHandle): Promise<boolean> {
  if (!(await isMapFolder(handle))) {
    notice(`"${handle.name}" is not a Mapora map folder - it has no meta.json.`, 'warn');
    return false;
  }
  if (!discardChanges()) return false;
  await session.openContainer({ store: storeFor(handle), name: handle.name });
  here = { kind: 'container', handle };
  await remember('container', handle);
  return true;
}

function openPlace(place: Place): Promise<boolean> {
  return place.kind === 'container'
    ? openMapFolder(place.handle)
    : openMmapFile(place.handle);
}

// ---- links between maps ----

/**
 * The folder links are followed in. A page reaches only folders it was given,
 * so maps that link to each other live in one, chosen once and remembered.
 * Asked for the first time it is needed - from a click, which a picker needs.
 */
async function mapsFolder(): Promise<FileSystemDirectoryHandle | undefined> {
  const stored = await storedMapsFolder();
  if (stored !== undefined && (await ensurePermission(stored, 'readwrite')))
    return stored;
  return chooseMapsFolder();
}

async function chooseMapsFolder(): Promise<FileSystemDirectoryHandle | undefined> {
  notice(
    'Choose the folder your maps are in. Links between maps are followed inside it.',
    'info',
  );
  const picked = await pickFolder('mapora-maps');
  notice('', 'info');
  if (picked === null) return undefined;
  await rememberMapsFolder(picked);
  return picked;
}

/** Where the open map is inside the maps folder, as names from it - or why it is not. */
async function placeInMapsFolder(): Promise<
  { folder: FileSystemDirectoryHandle; at: string[] } | undefined
> {
  if (here === undefined) {
    notice('Save this map first: a link is a path from where the map is saved.', 'warn');
    return undefined;
  }
  const folder = await mapsFolder();
  if (folder === undefined) return undefined;
  const at = await folder.resolve(here.handle);
  if (at === null) {
    notice(
      `"${here.handle.name}" is not in your maps folder "${folder.name}", so links from it cannot be followed. Keep maps that link to each other in that folder, or choose another under Recent.`,
      'warn',
    );
    return undefined;
  }
  return { folder, at };
}

/** Where back goes: each map left by a link, with the topic the link was on. */
const back: { readonly place: Place; readonly topic: TopicId }[] = [];

function renderBack(): void {
  const last = back[back.length - 1];
  backButton.disabled = last === undefined;
  backButton.title =
    last === undefined
      ? 'Back - to a map left by a link'
      : `Back to "${last.place.handle.name}"`;
}

/** Where a map link from the open map leads, in the maps folder - or why it cannot be reached. */
async function findLinked(href: string): Promise<Place | undefined> {
  const placed = await placeInMapsFolder();
  if (placed === undefined) return undefined;
  const path = resolveMapLink(placed.at.slice(0, -1), href);
  if (path === undefined) {
    notice(`"${href}" leads outside your maps folder "${placed.folder.name}".`, 'warn');
    return undefined;
  }
  try {
    let folder = placed.folder;
    for (const name of path.slice(0, -1)) folder = await folder.getDirectoryHandle(name);
    const name = path[path.length - 1]!;
    return isContainerName(name)
      ? { kind: 'container', handle: await folder.getDirectoryHandle(name) }
      : { kind: 'mmap', handle: await folder.getFileHandle(name) };
  } catch (error) {
    const name = (error as { name?: unknown }).name;
    if (name !== 'NotFoundError' && name !== 'TypeMismatchError') throw error;
    notice(`There is no map at "${href}" in your maps folder.`, 'warn');
    return undefined;
  }
}

/** Follow a link - and, for "Open there", land on `focus` in the map it opens. */
async function followLink(href: string, from: TopicId, focus?: TopicId): Promise<void> {
  const kind = linkKind(href);
  if (kind === 'web' || kind === 'mail') {
    window.open(href, '_blank', 'noopener,noreferrer');
    return;
  }
  if (kind !== 'map') return;
  const target = await findLinked(href);
  if (target === undefined) return;
  // The map being left saves itself first, if it saves at all.
  await session.flush();
  const leaving = here;
  if (!(await openPlace(target))) return;
  if (leaving !== undefined) back.push({ place: leaving, topic: from });
  renderBack();
  if (focus !== undefined && view.document.topics.some((t) => t.id === focus)) {
    view.goTo(focus);
  }
}

/** A linked map, read to be shown in place - never opened, nothing written. */
async function loadLinked(href: string): Promise<MaporaDocument | undefined> {
  const target = await findLinked(href);
  if (target === undefined) return undefined;
  try {
    return await readLinkedMap(
      target.kind === 'container'
        ? { kind: 'container', store: new BrowserFileStore(target.handle) }
        : {
            kind: 'mmap',
            bytes: new Uint8Array(await (await target.handle.getFile()).arrayBuffer()),
          },
      now(),
    );
  } catch (error) {
    notice(`"${href}" could not be read: ${String(error)}`, 'warn');
    return undefined;
  }
}

async function goBack(): Promise<void> {
  const last = back.pop();
  renderBack();
  if (last === undefined) return;
  const mode = last.place.kind === 'container' ? 'readwrite' : 'read';
  await session.flush();
  if (
    !(await ensurePermission(last.place.handle, mode)) ||
    !(await openPlace(last.place))
  ) {
    back.push(last);
    renderBack();
    return;
  }
  // Home to the topic the link was followed from.
  if (view.isShown(last.topic)) view.select(last.topic);
}

/** A map to link the selected topic to, as its path from this map; `undefined` if none. */
async function chooseLinkTarget(kind: 'container' | 'mmap'): Promise<string | undefined> {
  const placed = await placeInMapsFolder();
  if (placed === undefined) return undefined;
  const picked =
    kind === 'container'
      ? await pickFolder('mapora-link', placed.folder)
      : await pickMmap(placed.folder, 'mapora-link-mmap');
  if (picked === null) return undefined;
  if (picked.kind === 'directory' && !isContainerName(picked.name)) {
    notice(`"${picked.name}" is not a Mapora map folder - those end in .mapora.`, 'warn');
    return undefined;
  }
  const to = await placed.folder.resolve(picked);
  if (to === null) {
    notice(
      `"${picked.name}" is not in your maps folder "${placed.folder.name}" - links reach only maps in it.`,
      'warn',
    );
    return undefined;
  }
  return relativeMapLink(placed.at.slice(0, -1), to);
}

async function openRecent(entry: RecentEntry): Promise<void> {
  recentEl.open = false;
  const mode = entry.kind === 'container' ? 'readwrite' : 'read';
  if (!(await ensurePermission(entry.handle, mode))) {
    notice(`Permission to open "${entry.name}" was not given.`, 'warn');
    return;
  }
  try {
    if (entry.kind === 'container') {
      await openMapFolder(entry.handle as FileSystemDirectoryHandle);
    } else {
      await openMmapFile(entry.handle as FileSystemFileHandle);
    }
  } catch (error) {
    if ((error as { name?: unknown }).name !== 'NotFoundError') throw error;
    // Moved or deleted since: drop it, rather than offer it again.
    await forget(entry.key);
    notice(
      `"${entry.name}" is no longer where it was, so it was removed from Recent.`,
      'warn',
    );
  }
}

async function renderRecent(): Promise<void> {
  const entries = await listRecent();
  recentList.replaceChildren(
    ...(entries.length === 0
      ? [
          Object.assign(document.createElement('div'), {
            className: 'empty',
            textContent: 'Nothing yet',
          }),
        ]
      : entries.map((entry) => {
          const button = document.createElement('button');
          button.textContent = entry.name;
          button.title =
            entry.kind === 'container' ? 'Mapora map folder' : 'MindManager map';
          button.dataset['kind'] = entry.kind;
          button.addEventListener(
            'click',
            guarded(() => openRecent(entry)),
          );
          return button;
        })),
    exampleButton(),
    mapsFolderButton(),
  );
}

/** At the foot of Recent, so it can be found again after the first visit. */
function exampleButton(): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = 'foot';
  button.textContent = 'Open the example map';
  button.title = 'A small plan to try things on';
  button.addEventListener('click', () => {
    recentEl.open = false;
    openExample();
    view.focus();
  });
  return button;
}

/** Also there: which folder links are followed in, and a way to change it. */
function mapsFolderButton(): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = 'foot';
  button.textContent = 'Maps folder…';
  button.title = 'The folder links between maps are followed in';
  void storedMapsFolder().then((folder) => {
    if (folder !== undefined) button.textContent = `Maps folder: ${folder.name}…`;
  });
  button.addEventListener(
    'click',
    guarded(async () => {
      recentEl.open = false;
      await chooseMapsFolder();
    }),
  );
  return button;
}

// ---- saving ----

/** "Save as": a NEW map folder inside a folder the user picks. */
async function pickSaveTarget(suggested: string): Promise<SaveTarget | null> {
  const parent = await pickFolder('mapora-save');
  if (parent === null) return null;
  const folder = await newMapFolder(parent, folderBaseName(suggested));
  return { store: storeFor(folder), name: folder.name };
}

async function afterSave(saved: boolean): Promise<void> {
  const folder = session.store === undefined ? undefined : folders.get(session.store);
  if (saved && folder !== undefined) {
    here = { kind: 'container', handle: folder };
    await remember('container', folder);
  }
}

const save = async (): Promise<void> => afterSave(await session.save(pickSaveTarget));
const saveAs = async (): Promise<void> => afterSave(await session.saveAs(pickSaveTarget));

// ---- chrome ----

const openMmap = guarded(async () => {
  const handle = await pickMmap();
  if (handle !== null) await openMmapFile(handle);
});
const openFolder = guarded(async () => {
  const handle = await pickFolder('mapora-open');
  if (handle !== null) await openMapFolder(handle);
});

backButton.addEventListener('click', guarded(goBack));
renderBack();
document.querySelector('#new-map')!.addEventListener('click', () => {
  newMap();
  view.focus();
});
document.querySelector('#open-example')!.addEventListener('click', () => {
  openExample();
  view.focus();
});
document.querySelector('#open-mmap')!.addEventListener('click', openMmap);
document.querySelector('#open-container')!.addEventListener('click', openFolder);
document.querySelector('#save')!.addEventListener('click', guarded(save));
document.querySelector('#save-as')!.addEventListener('click', guarded(saveAs));
recentEl.addEventListener('toggle', () => {
  if (recentEl.open) void renderRecent();
});

window.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey)) return;
  const key = event.key.toLowerCase();
  // Edge's own Ctrl+S saves the PAGE; here it saves the map.
  if (key === 's') {
    event.preventDefault();
    guarded(event.shiftKey ? saveAs : save)();
  } else if (key === 'o') {
    event.preventDefault();
    openMmap();
  }
});

// Closing the window with unsaved work asks first.
window.addEventListener('beforeunload', (event) => {
  if (view.dirty) event.preventDefault();
});

// A map double-clicked in Explorer, once the app is installed.
onLaunch((handle) =>
  guarded(async () => {
    await openMmapFile(handle);
  })(),
);

// Offline: the service worker keeps the last version served, so the
// installed app opens without the network or the local server. Production only - in
// development it would serve stale modules.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((error: unknown) => {
    console.warn('offline support unavailable:', error);
  });
}

// A window going away - closed, minimised, switched from - saves a waiting
// autosave at once, rather than after a pause that may never come.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void session.flush();
});

ready = true;
// `#example` is a link straight to it, from the README. Otherwise it is offered,
// to someone who has not opened a map here yet.
if (location.hash === '#example') openExample();
else
  listRecent().then(
    (recent) => (welcomeEl.hidden = recent.length > 0),
    () => undefined, // no list to read: nothing to offer over
  );

// After the example, which clears the notice as any new map does.
if (!supported()) {
  notice(
    'This browser cannot open or save maps, so what you make here is lost when you leave. Use Microsoft Edge or Google Chrome on a computer.',
    'warn',
  );
  for (const id of ['#open-mmap', '#open-container', '#save', '#save-as']) {
    document.querySelector<HTMLButtonElement>(id)!.disabled = true;
  }
}

view.focus();
renderTitle();
view.draw(); // a status now that everything exists, so the toolbar shows what it can do
