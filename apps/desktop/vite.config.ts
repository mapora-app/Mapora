import { defineConfig } from 'vite';
import { viewerScript } from '../../packages/ui/viewer-plugin.ts';

export default defineConfig({
  plugins: [viewerScript()],
  // Tauri drives this server; a fixed port is what tauri.conf.json's devUrl
  // points at, and failing loudly beats silently moving to 5175 and showing
  // the shell a blank window.
  server: { port: 5174, strictPort: true },
  clearScreen: false,
  resolve: {
    alias: [
      // See the same alias in apps/dev: Vite's dev mode picks loro-crdt's
      // `development` condition, which is the BUNDLER build, whose wasm-bindgen
      // glue expects a bundler to instantiate the .wasm and so throws "Cannot
      // read properties of undefined (reading 'memory')". The ./browser build
      // self-initialises. Exact match, or this would rewrite its own target.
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
    // The shell ships a current WebView2, so there is no old-browser floor to
    // transpile down to.
    target: 'esnext',
    sourcemap: true,
  },
});
