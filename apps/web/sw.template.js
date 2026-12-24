/**
 * Offline for the installed app: it opens without the network, or without the
 * local server that installed it.
 *
 * A TEMPLATE. The build writes the real `sw.js` from it, filling in this
 * build's version and the exact list of its files (see vite.config.ts). An
 * earlier version cached files only as they passed through it - and on the
 * first visit everything had loaded before it was installed, so nothing was
 * cached and the app came up blank offline. Precaching at install fixes that.
 *
 * Each build gets its own cache, named by version. A new build changes this
 * file, so the browser installs the new worker, which caches the new files
 * and, once active, deletes every older cache.
 *
 * Network first, cache as fallback: with the server up - a site, or `pnpm web` - every
 * request goes to the network and refreshes the cache; with it down, the
 * connection is refused at once and the cache answers. Only this origin's
 * GETs are touched.
 */
const VERSION = __VERSION__;
const PRECACHE = __PRECACHE__;
const PREFIX = 'mapora-';
const CACHE = `${PREFIX}${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // All or nothing: a half-cached app is worse than none, because it
      // would install, then fail offline on whichever file is missing.
      // `reload` goes past the browser's own HTTP cache: a web host lets pages be
      // kept for minutes, and an old page beside new scripts comes up blank.
      await cache.addAll(PRECACHE.map((path) => new Request(path, { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin)
    return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      let fresh;
      try {
        // Asked of the server every time, not taken from the HTTP cache: just
        // after an update that could hold the last version's page, whose scripts
        // the host no longer has.
        fresh = await fetch(request, { cache: 'no-cache' });
        if (fresh.ok) {
          await cache.put(request, fresh.clone());
          return fresh;
        }
      } catch {
        // No network, or the local server is not running.
      }
      // ignoreVary: Vite's server sends `Vary: Origin`, and the page loads
      // its script and stylesheet with `crossorigin`, so those requests carry
      // an Origin header the install-time ones did not. Respecting Vary, the
      // cache missed exactly those two files and the app came up blank
      // offline. The files are this origin's own and do not vary by it.
      const cached = await cache.match(request, {
        ignoreSearch: true,
        ignoreVary: true,
      });
      if (cached !== undefined) return cached;
      // Launched with a file, or at any in-app URL: the app is one page.
      if (request.mode === 'navigate') {
        const shell = await cache.match('./', { ignoreVary: true });
        if (shell !== undefined) return shell;
      }
      return fresh ?? Response.error();
    })(),
  );
});
