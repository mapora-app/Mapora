/**
 * The interactive HTML export's viewer, built for a page to carry inline:
 * `import viewerScript from 'virtual:mapora-viewer'` is its code - one
 * script holding everything it uses. The app never runs it; a page exported
 * with it does (src/interactive-html.ts).
 *
 * A build of its own, not a chunk of the app's: the page needs the viewer
 * whole and alone, as one script whose hash its security policy names.
 */
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'vite';

const ID = 'virtual:mapora-viewer';
const RESOLVED = `\0${ID}`;
const ENTRY = fileURLToPath(new URL('./src/viewer/viewer.ts', import.meta.url));

async function bundle(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      lib: {
        entry: ENTRY,
        formats: ['iife'],
        name: 'maporaViewer',
        fileName: () => 'viewer.js',
      },
      write: false,
      minify: true,
      // Whatever browser the page is opened in, not only the app's.
      target: 'es2022',
      sourcemap: false,
      emptyOutDir: false,
    },
  });
  for (const output of Array.isArray(result) ? result : [result]) {
    if (!('output' in output)) continue;
    for (const chunk of output.output)
      if (chunk.type === 'chunk' && chunk.isEntry) return chunk.code;
  }
  throw new Error('The viewer build gave no script.');
}

export function viewerScript(): Plugin {
  let code: Promise<string> | undefined;
  return {
    name: 'mapora-viewer',
    resolveId: (id) => (id === ID ? RESOLVED : undefined),
    async load(id) {
      if (id !== RESOLVED) return undefined;
      code ??= bundle();
      return `export default ${JSON.stringify(await code)};`;
    },
  };
}
