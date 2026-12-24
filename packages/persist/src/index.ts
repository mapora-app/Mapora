/**
 * @mapora/persist - the `.mapora` container, and the commit protocol that
 * makes a save survive a crash.
 *
 * See docs/03-file-format.md and gate 5 in docs/08-quality-gates.md.
 */
export {
  CONTAINER,
  crdtStateName,
  crdtStateNames,
  openContainer,
  peekContainer,
  readMeta,
  recoverContainer,
  saveContainer,
  type ContainerMeta,
  type OpenResult,
  type Recovery,
  type SaveOptions,
} from './container.ts';

// A map more than one writer saves - an agent, another window, another machine.
export { SharedContainer, type SharedWriter } from './shared.ts';

// A map's images and attachments, beside the document - see ADR-0020.
export {
  FILES_DIR,
  ensureFiles,
  getFile,
  putFile,
  sha256Hex,
  storedFiles,
} from './files.ts';

export {
  FaultStore,
  MemoryStore,
  SimulatedCrash,
  TornWriteStore,
  type FileStore,
} from './store.ts';

// Environment-free: it talks to the browser through structural types it
// declares itself, so importing it pulls in nothing platform-specific.
export {
  BrowserFileStore,
  type FsDirectoryHandle,
  type FsFileHandle,
  type FsWritable,
} from './browser-store.ts';

// NodeFileStore and containerRoot are NOT re-exported here. They import
// node:fs, and this entry point is imported by the Tauri shell's frontend,
// where that is a bundler error rather than a missing feature. The commit
// protocol above is environment-free by design; reach the node adapter at
// @mapora/persist/node.
