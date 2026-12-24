import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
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
      const precache = ['/', ...[...built, ...fromPublic].map((name) => `/${name}`)];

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
  plugins: [serviceWorker(), viewerScript()],
  server: { port: 5191, strictPort: true },
  preview: { port: 5190, strictPort: true },
  clearScreen: false,
  resolve: {
    alias: [
      // As in apps/dev and apps/desktop: Vite's dev mode would pick loro-crdt's
      // bundler build, whose glue cannot instantiate its own .wasm. The
      // ./browser build self-initialises. Exact match, or this rewrites itself.
      { find: /^loro-crdt$/, replacement: 'loro-crdt/browser' },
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
