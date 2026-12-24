import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { POLICY } from '../vite.config.ts';

const read = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** ADR-0041: one build, at the root of a local address or in a folder of a site. */
describe('the web app, wherever it is served from', () => {
  it('names its own files by relative address', () => {
    const manifest = JSON.parse(read('public/manifest.webmanifest')) as {
      id?: string;
      start_url: string;
      scope: string;
      icons: { src: string }[];
      file_handlers: { action: string }[];
    };
    const addresses = [
      manifest.start_url,
      manifest.scope,
      ...manifest.icons.map((icon) => icon.src),
      ...manifest.file_handlers.map((handler) => handler.action),
    ];
    for (const address of addresses) expect(address).toMatch(/^\.\//);
    // An id is resolved against the origin, not the folder: "/" would claim the whole site.
    expect(manifest.id).toBeUndefined();

    expect(read('src/main.ts')).toContain(`serviceWorker.register('./sw.js')`);
    expect(read('sw.template.js')).not.toMatch(/match\('\//);
    for (const [, address] of read('index.html').matchAll(/<link [^>]*href="([^"]*)"/g))
      expect(address).toMatch(/^\.\//);
  });

  it('may reach nothing but itself, so a map cannot be sent anywhere', () => {
    expect(POLICY).toContain("default-src 'none'");
    expect(POLICY).toContain("connect-src 'self'");
    expect(POLICY).not.toMatch(/https?:|\*|'unsafe-eval'/);
    expect(POLICY).toMatch(/script-src 'self' 'wasm-unsafe-eval';/);
  });
});
