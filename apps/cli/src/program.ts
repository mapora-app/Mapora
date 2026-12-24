/**
 * What this program is when it runs: Mapora's source, or the package from npm
 * (ADR-0042). They are the same commands, started differently - and the lines
 * it prints for a person to copy have to start the one they have.
 */

/** Filled in by the package's build (vite.config.ts); not there in the source. */
declare const __MAPORA_VERSION__: string | undefined;

/** The package's version, or undefined when run from the source. */
export const VERSION: string | undefined =
  typeof __MAPORA_VERSION__ === 'string' ? __MAPORA_VERSION__ : undefined;

/**
 * How to run this program again, as the start of a line to copy.
 *
 * `npx` only where npx started it: it looks for a program of that name in the
 * folder it is run in first, so in a project somebody else wrote, `mapora` -
 * the installed one - is the safer line to give.
 */
export function programLine(
  script: string = process.argv[1] ?? '',
  packaged: boolean = VERSION !== undefined,
): string {
  if (!packaged) return `node "${script}"`;
  return /[\\/]_npx[\\/]/.test(script) ? 'npx mapora' : 'mapora';
}
