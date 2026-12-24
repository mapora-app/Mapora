/**
 * Loro for the npm package, standing in for `loro-crdt` there (the alias in
 * vite.config.ts). Its WebAssembly is one file beside the program, read at the
 * start; loro-crdt's Node build is CommonJS and finds its own by a path that a
 * bundle does not keep. Not used when running from the source.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSync } from 'loro-crdt/web/loro_wasm.js';

initSync({
  module: readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'loro_wasm_bg.wasm'),
  ),
});

export * from 'loro-crdt/web';
