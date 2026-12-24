import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173, strictPort: true },
  resolve: {
    alias: [
      // loro-crdt's "browser" export is conditional, and Vite's dev mode picks
      // its `development` branch - the BUNDLER build, whose wasm-bindgen glue
      // expects a bundler to instantiate the .wasm and therefore throws
      // "Cannot read properties of undefined (reading 'memory')" in the browser.
      // The explicit ./browser build self-initialises via
      // `new URL("./loro_wasm_bg.wasm", import.meta.url)`, so point straight at
      // it and skip condition resolution. Exact match, or the alias would also
      // rewrite "loro-crdt/browser" itself.
      { find: /^loro-crdt$/, replacement: 'loro-crdt/browser' },
    ],
  },
  // These export TypeScript source, so Vite must transform them rather than
  // treat them as pre-built dependencies. loro-crdt is excluded so the dep
  // optimizer does not re-bundle the wasm glue and break the self-init above.
  optimizeDeps: {
    exclude: [
      '@mapora/core',
      '@mapora/crdt',
      '@mapora/layout',
      '@mapora/render',
      '@mapora/ui',
      'loro-crdt',
    ],
  },
});
