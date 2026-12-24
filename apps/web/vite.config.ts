import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { viewerScript } from '../../packages/ui/viewer-plugin.ts';

/** Every file under `dir`, as `/`-separated paths relative to it. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'),
    );
}

/**
 * Writes `sw.js` from sw.template.js with this build's exact file list and a
 * version derived from it, so the service worker can precache the whole app
 * at install. See the template for why caching on the fly was not enough.
 *
 * The version hashes the worker template, the file NAMES (Vite puts a content
 * hash in each) and the CONTENTS of public/ (whose names never change), so it
 * moves exactly when something served would differ.
 */
function serviceWorker(): Plugin {
  let root = '';
  let publicDir = '';
  return {
    name: 'mapora-service-worker',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      publicDir = config.publicDir;
    },
    generateBundle(_options, bundle) {
      const built = Object.keys(bundle).filter((name) => !name.endsWith('.map'));
      const fromPublic = filesUnder(publicDir);
      // Relative, so resolved from where sw.js is: the app may be served from a
      // folder of a site, not only from its root (ADR-0041).
      const precache = ['./', ...[...built, ...fromPublic].map((name) => `./${name}`)];

      const template = readFileSync(join(root, 'sw.template.js'), 'utf8');
      const version = createHash('sha256').update(template);
      for (const name of precache)
        version.update(`${name}
`);
      for (const name of fromPublic) version.update(readFileSync(join(publicDir, name)));

      const source = template
        .replace('__VERSION__', JSON.stringify(version.digest('hex').slice(0, 16)))
        .replace('__PRECACHE__', JSON.stringify(precache));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

/**
 * What the built page may load and reach: itself, and nothing else. The app
 * holds folders of the person's own, and this has the browser - not a promise
 * in a README - keep what is in them from being sent anywhere. Only a click on
 * a link leaves. Built pages only: Vite's development server needs more.
 *
 * `wasm-unsafe-eval` is Loro's WebAssembly and allows no JavaScript eval;
 * `blob:` and `data:` are the pictures in a map.
 */
export const POLICY = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function contentPolicy(): Plugin {
  return {
    name: 'mapora-content-policy',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: POLICY },
        injectTo: 'head-prepend',
      },
    ],
  };
}

/**
 * Two fixed ports, and they are not interchangeable.
 *
 * 5190 is the INSTALLED app's address. An installed web app belongs to its
 * origin - scheme, host AND port - and so do its folder permissions and its
 * list of recent maps. Serve it from another port and Edge sees a different,
 * uninstalled site that has never been given a folder. `strictPort` makes a
 * taken port an error instead of a silent move to 5191.
 *
 * 5191 is development, deliberately another origin, so working on the app
 * never disturbs the installed copy.
 */
export default defineConfig({
  // Relative addresses, so one build serves http://localhost:5190/ and a folder
  // of a site alike.
  base: './',
  plugins: [contentPolicy(), serviceWorker(), viewerScript()],
  server: { port: 5191, strictPort: true },
  preview: { port: 5190, strictPort: true },
  clearScreen: false,
  resolve: {
    alias: [
      // Vite's dev mode would pick loro-crdt's bundler build, whose glue cannot
      // instantiate its own .wasm; ours also loads offline (src/loro.ts). Exact
      // match, or it would rewrite the import inside that file.
      {
        find: /^loro-crdt$/,
        replacement: fileURLToPath(new URL('./src/loro.ts', import.meta.url)),
      },
    ],
  },
  optimizeDeps: {
    exclude: [
      '@mapora/convert',
      '@mapora/core',
      '@mapora/crdt',
      '@mapora/persist',
      '@mapora/render',
      '@mapora/layout',
      '@mapora/ui',
      'loro-crdt',
    ],
  },
  build: {
    // Edge only, and a current one: the File System Access API is the point.
    target: 'esnext',
    sourcemap: true,
  },
});
