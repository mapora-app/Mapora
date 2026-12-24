/**
 * Loro, loaded in a way that works offline. Stands in for `loro-crdt` in this
 * app (the alias in vite.config.ts).
 *
 * loro-crdt's ./browser build reads its WebAssembly with a synchronous
 * XMLHttpRequest. Browsers do not pass those to a service worker, so offline
 * the page came from the cache and then stopped, blank, at this one file. The
 * ./web build fetches it like any other.
 */
// From the file itself: the package's types for ./web leave its default out.
import init from 'loro-crdt/web/loro_wasm.js';

// Everything that imports Loro waits for this, so nothing can use it too soon.
await init();

export * from 'loro-crdt/web';
