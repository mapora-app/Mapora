/**
 * Builds the npm package `mapora` into dist/ (ADR-0042): the command line as one
 * JavaScript file, Loro's WebAssembly beside it, and nothing to install with it.
 *
 * Not minified: what people run with access to their maps should be readable.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string =>
  readFileSync(join(here, path), 'utf8').replace(/\r\n/g, '\n');
const { version, license } = JSON.parse(read('package.json')) as {
  version: string;
  license: string;
};

interface Bundled {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly dir: string;
}

/** The package a bundled file came from, or undefined for Mapora's own. */
function packageOf(file: string): Bundled | undefined {
  if (!file.includes('node_modules')) return undefined;
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const found = JSON.parse(readFileSync(manifest, 'utf8')) as Partial<Bundled>;
    // Some have a package.json inside that only says how to load a folder.
    if (found.name === undefined || found.version === undefined) continue;
    return {
      name: found.name,
      version: found.version,
      license: found.license ?? 'unknown',
      dir,
    };
  }
  return undefined;
}

/** What else belongs in the package - and the licences of what was built into it. */
function packageFiles(): Plugin {
  return {
    name: 'mapora-package-files',
    generateBundle(_options, bundle) {
      const bundled = new Map<string, Bundled>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        if (chunk.fileName !== 'mapora.js')
          this.error(`the package is one program, not also ${chunk.fileName}`);
        for (const id of chunk.imports)
          if (!isBuiltin(id)) this.error(`${id} was left out of the package`);
        for (const file of Object.keys(chunk.modules)) {
          // Rolldown marks its own helpers, and CommonJS wrappers, around the path.
          const from = packageOf(file.replace(/^\0/, '').replace(/\?.*$/, ''));
          if (from !== undefined) bundled.set(from.name, from);
        }
      }
      const loro = bundled.get('loro-crdt');
      if (loro === undefined) return this.error('Loro is not in the package');

      const notices = [...bundled.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((from) => {
          const file = readdirSync(from.dir).find((name) => /^licen[cs]e/i.test(name));
          if (file === undefined) return this.error(`${from.name} has no licence file`);
          const text = readFileSync(join(from.dir, file), 'utf8').replace(/\r\n/g, '\n');
          return `## ${from.name} ${from.version} (${from.license})\n\n${text.trim()}\n`;
        });

      const emit = (fileName: string, source: string | Uint8Array): void => {
        this.emitFile({ type: 'asset', fileName, source });
      };
      emit('loro_wasm_bg.wasm', readFileSync(join(loro.dir, 'web', 'loro_wasm_bg.wasm')));
      emit('LICENSE', read('LICENSE'));
      emit('README.md', read('README.md'));
      emit(
        'THIRD-PARTY-NOTICES.md',
        `# What is built into this package\n\n${notices.join('\n')}`,
      );
      emit(
        'package.json',
        `${JSON.stringify(
          {
            name: 'mapora',
            version,
            description:
              'Mind maps as plain folders, shared with AI agents: an MCP server and command line for Mapora',
            keywords: ['mcp', 'mind-map', 'mindmap', 'mindmanager', 'agents'],
            license,
            homepage: 'https://github.com/mapora-app/Mapora#readme',
            repository: {
              type: 'git',
              url: 'git+https://github.com/mapora-app/Mapora.git',
              directory: 'apps/cli',
            },
            bugs: { url: 'https://github.com/mapora-app/Mapora/issues' },
            type: 'module',
            bin: { mapora: 'mapora.js' },
            engines: { node: '>=22' },
          },
          null,
          2,
        )}\n`,
      );
    },
  };
}

export default defineConfig({
  root: here,
  plugins: [packageFiles()],
  define: { __MAPORA_VERSION__: JSON.stringify(version) },
  resolve: {
    // Exact, or it would rewrite the import inside that file.
    alias: [{ find: /^loro-crdt$/, replacement: join(here, 'src', 'loro-packaged.ts') }],
  },
  ssr: { noExternal: true },
  build: {
    ssr: 'src/main.ts',
    target: 'node22',
    minify: false,
    emptyOutDir: true,
    rolldownOptions: { output: { entryFileNames: 'mapora.js' } },
  },
});
