/**
 * The Mapora window.
 *
 * Thin by intent. The map is `@mapora/ui`'s MapView, opening and saving
 * are its MapSession - shared with the browser build - and what is left here
 * is genuinely about being a desktop app: file paths, native dialogs, and a
 * map handed to us by Explorer.
 *
 * AGPL-3.0-only. See docs/06-licensing.md.
 */
import '@mapora/ui/chrome.css';
import viewerScript from 'virtual:mapora-viewer';
import {
  isContainerName,
  linkKind,
  relativeMapLink,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type TopicId,
} from '@mapora/core';
import type { FileStore } from '@mapora/persist';
import { loroFactory, randomPeer } from '@mapora/crdt';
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
  type MapViewStatus,
  type SaveTarget,
} from '@mapora/ui';
import { TauriFileStore, shell, type Opened } from './tauri-store.ts';

const ACTOR = 'user:local' as ActorRef;
// This window's own: an agent, another window or the other machine writing
// the same map each needs one of its own, or their changes collide.
const PEER = randomPeer();

const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
const statusEl = document.querySelector<HTMLDivElement>('#status')!;
const titleEl = document.querySelector<HTMLDivElement>('#title')!;
const noticeEl = document.querySelector<HTMLDivElement>('#notice')!;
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
  onFollowLink: (href, from, focus) => void followLink(href, from, focus),
  loadLinked: (href) => loadLinked(href),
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
});

// The selected topic's details, beside the map.
const panel = new TopicPanel(document.querySelector<HTMLElement>('#panel')!, view, {
  chooseMap: (kind) => chooseLinkTarget(kind),
});

// Ctrl+F, over the map.
const find = new FindBar(document.querySelector<HTMLElement>('#find')!, view);
find.bindKeys(window);

// The selected topic's note, beside the map - with the details panel or without.
const notes = new NotesPane(document.querySelector<HTMLElement>('#notes')!, view);

// Which topics the map shows, and views saved by name - ADR-0028.
const filterBar = new FilterBar(document.querySelector<HTMLElement>('#filter')!, view);

// What agents suggest, to accept or reject part by part - ADR-0026 - and
// whether they may change this map directly instead, the person's own say,
// kept in their profile by the shell - ADR-0033.
const folderOfMap = (): string | undefined =>
  here?.kind === 'container' ? here.path : undefined;
const suggestions = new SuggestionsPane(
  document.querySelector<HTMLElement>('#suggestions')!,
  view,
  {
    onArrived: (text) => notice(text, 'info'),
    onProblem: (text) => notice(text, 'warn'),
    direct: {
      read: async () => {
        const root = folderOfMap();
        return root === undefined ? undefined : shell.agentsDirect(root);
      },
      allow: async () => {
        const root = folderOfMap();
        return root === undefined ? undefined : shell.agentsAllowDirect(root);
      },
      suggestOnly: async () => {
        const root = folderOfMap();
        return root === undefined ? undefined : shell.agentsSuggestOnly(root);
      },
    },
  },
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
    { keys: ['Ctrl+Shift+S'], does: 'Save as' },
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
// The command line may have changed what agents may do meanwhile.
window.addEventListener('focus', () => void suggestions.refreshDirect());

function renderTitle(): void {
  const name = session.name;
  const mark = view.dirty ? ' •' : '';
  titleEl.textContent = `${name}${mark}`;
  // An imported map's report - what came across, what did not - on hover.
  titleEl.title = session.importReport ?? '';
  document.title = `${name}${mark} — Mapora`;
}

function showStatus(status: MapViewStatus): void {
  statusEl.innerHTML = statusHtml(status);
  if (!ready) return;
  renderTitle();
  panel.update();
  today.update();
  toolbar.update(status);
  notes.update();
  suggestions.update();
  filterBar.update();
  gantt.refresh();
}

/**
 * Ask before anything replaces a map with unsaved changes. The browser build
 * always asked; this shell opened over them without a word.
 */
function discardChanges(): boolean {
  notes.flush(); // a note half-typed is a change too
  return (
    !view.dirty || window.confirm(`Discard the unsaved changes to "${session.name}"?`)
  );
}

/** Where a map lives: its container, or the .mmap it was imported from. */
interface Place {
  readonly path: string;
  readonly kind: 'container' | 'mmap';
}

/** Where the open map lives - what its links are followed from. Undefined until saved. */
let here: Place | undefined;

/** Each store's folder, so a save can say where the map now lives. */
const storePaths = new WeakMap<FileStore, string>();

function storeAt(path: string): TauriFileStore {
  const store = new TauriFileStore(path);
  storePaths.set(store, path);
  return store;
}

function newMap(): void {
  if (!discardChanges()) return;
  session.newMap(blankMap(ACTOR, now()));
  here = undefined;
  void suggestions.refreshDirect();
}

async function openMmap(opened: Opened): Promise<boolean> {
  if (opened.bytes === null) return false;
  if (!discardChanges()) return false;
  // The shell saves an imported map as a container beside the .mmap.
  const container = await shell.containerFor(opened.path);
  session.importMmap(
    Uint8Array.from(opened.bytes),
    fileNameOf(opened.path),
    storeAt(container),
  );
  here = { path: opened.path, kind: 'mmap' };
  void suggestions.refreshDirect();
  return true;
}

async function openExisting(path: string): Promise<boolean> {
  if (!discardChanges()) return false;
  await session.openContainer({
    store: storeAt(path),
    name: fileNameOf(path),
  });
  here = { path, kind: 'container' };
  void suggestions.refreshDirect();
  return true;
}

function openOpened(opened: Opened): Promise<boolean> {
  return opened.kind === 'mmap' ? openMmap(opened) : openExisting(opened.path);
}

/** A Windows path's names, drive first. Both separators: the dialogs give back-, links forward-slashes. */
function segmentsOf(path: string): string[] {
  return path.split(/[\\/]/).filter((part) => part !== '');
}

function fileNameOf(path: string): string {
  const parts = segmentsOf(path);
  return parts[parts.length - 1] ?? path;
}

async function pickSaveTarget(suggested: string): Promise<SaveTarget | null> {
  const path = await shell.pickSaveTarget(suggested);
  return path === null ? null : { store: storeAt(path), name: fileNameOf(path) };
}

/** After a save, the map lives in the container it was saved to. */
function afterSave(saved: boolean): boolean {
  const path = session.store === undefined ? undefined : storePaths.get(session.store);
  if (saved && path !== undefined) {
    here = { path, kind: 'container' };
    void suggestions.refreshDirect();
  }
  return saved;
}

const save = async (): Promise<boolean> => afterSave(await session.save(pickSaveTarget));
const saveAs = async (): Promise<boolean> =>
  afterSave(await session.saveAs(pickSaveTarget));

// ---- links between maps ----

/** Where Back goes: each map left by a link, with the topic the link was on. */
const back: { readonly place: Place; readonly topic: TopicId }[] = [];

function renderBack(): void {
  const last = back[back.length - 1];
  backButton.disabled = last === undefined;
  backButton.title =
    last === undefined
      ? 'Back - to a map left by a link'
      : `Back to "${fileNameOf(last.place.path)}"`;
}

/** Follow a link - and, for "Open there", land on `focus` in the map it opens. */
async function followLink(href: string, from: TopicId, focus?: TopicId): Promise<void> {
  const kind = linkKind(href);
  if (kind === 'web' || kind === 'mail') {
    // The shell has no opener plugin yet, so it cannot hand an address to the
    // system browser; the page is never opened inside the app's own window.
    notice(`Web and mail links open from the browser build for now: ${href}`, 'info');
    return;
  }
  if (kind !== 'map') return;
  if (here === undefined) {
    notice('Save this map first: a link is a path from where the map is saved.', 'warn');
    return;
  }
  let opened: Opened;
  try {
    opened = await shell.followLink(here.path, href);
  } catch (error) {
    notice(`That link did not open: ${String(error)}`, 'warn');
    return;
  }
  await session.flush(); // the map being left saves itself first
  const leaving = here;
  if (!(await openOpened(opened))) return;
  back.push({ place: leaving, topic: from });
  renderBack();
  if (focus !== undefined && view.document.topics.some((t) => t.id === focus)) {
    view.goTo(focus);
  }
}

/** A linked map, read to be shown in place - never opened as the map being edited. */
async function loadLinked(href: string): Promise<MaporaDocument | undefined> {
  if (here === undefined) {
    notice('Save this map first: a link is a path from where the map is saved.', 'warn');
    return undefined;
  }
  try {
    const opened = await shell.followLink(here.path, href);
    return await readLinkedMap(
      opened.kind === 'container'
        ? { kind: 'container', store: new TauriFileStore(opened.path) }
        : { kind: 'mmap', bytes: Uint8Array.from(opened.bytes ?? []) },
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
  let opened: Opened;
  try {
    opened = await shell.reopenMap(last.place.path);
  } catch (error) {
    notice(`That map did not open again: ${String(error)}`, 'warn');
    return;
  }
  await session.flush();
  if (!(await openOpened(opened))) {
    back.push(last);
    renderBack();
    return;
  }
  if (view.isShown(last.topic)) view.select(last.topic);
}

/** A map to link the selected topic to, as its path from this map; `undefined` if none. */
async function chooseLinkTarget(kind: 'container' | 'mmap'): Promise<string | undefined> {
  if (here === undefined) {
    notice('Save this map first: a link is a path from where the map is saved.', 'warn');
    return undefined;
  }
  const picked = await shell.pickLinkTarget(kind === 'container');
  if (picked === null) return undefined;
  const to = segmentsOf(picked);
  if (kind === 'container' && !isContainerName(to[to.length - 1] ?? '')) {
    notice(
      `"${fileNameOf(picked)}" is not a Mapora map folder - those end in .mapora.`,
      'warn',
    );
    return undefined;
  }
  const from = segmentsOf(here.path).slice(0, -1);
  // A link is relative, and no relative path crosses from one drive to another.
  if ((from[0] ?? '').toLowerCase() !== (to[0] ?? '').toLowerCase()) {
    notice('A link reaches maps on the same drive as this one.', 'warn');
    return undefined;
  }
  return relativeMapLink(from, to);
}

// ---- chrome ----

backButton.addEventListener('click', () => {
  void goBack().finally(() => view.focus());
});
renderBack();

document.querySelector('#new-map')!.addEventListener('click', () => {
  newMap();
  view.focus();
});

document.querySelector('#open-mmap')!.addEventListener('click', async () => {
  const picked = await shell.pickMap();
  if (picked !== null) await openMmap(picked);
  view.focus();
});

document.querySelector('#open-container')!.addEventListener('click', async () => {
  const picked = await shell.pickContainer();
  if (picked !== null) await openExisting(picked.path);
  view.focus();
});

document.querySelector('#save')!.addEventListener('click', async () => {
  await save();
  view.focus();
});

document.querySelector('#save-as')!.addEventListener('click', async () => {
  await saveAs();
  view.focus();
});

window.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey)) return;
  // Lower-cased: with Shift held the key is 'S', and Ctrl+Shift+S never
  // reached Save as.
  const key = event.key.toLowerCase();
  if (key === 's') {
    event.preventDefault();
    void (event.shiftKey ? saveAs() : save());
  }
  if (key === 'o') {
    event.preventDefault();
    void shell.pickMap().then(async (picked) => {
      if (picked !== null) await openMmap(picked);
    });
  }
});

// A window going away - closed, minimised, switched from - saves a waiting
// autosave at once, rather than after a pause that may never come.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void session.flush();
});

ready = true;

// A map opened from Explorer arrives as argv, not through a dialog.
void shell.startupFile().then(async (opened) => {
  if (opened === null) {
    renderTitle();
    return;
  }
  if (opened.kind === 'mmap') await openMmap(opened);
  else await openExisting(opened.path);
});

view.focus();
renderTitle();
view.draw(); // a status now that everything exists, so the toolbar shows what it can do
