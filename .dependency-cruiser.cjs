/**
 * Gate 1 - boundaries. See docs/01-architecture.md and docs/08-quality-gates.md.
 *
 * Dependencies may only point DOWN this list:
 *   schema <- core <- layout, convert, persist, crdt, sdk, agent <- render <- ui <- apps
 *
 * Packages not yet created are still covered: the rules match by path, so a
 * violation is caught the day the package appears.
 *
 * The licence rule DERIVES its package lists from each manifest's `license`
 * field rather than restating them in a regex here. An earlier version carried
 * a hardcoded `(schema|core|layout|...)` list, which is the same fact written
 * twice: adding an Apache package meant remembering to edit this file, and
 * forgetting left the new package unguarded while the gate still reported
 * success. Constitution rule 5 - one implementation per concept - applies to
 * the enforcers too, not only to the code they guard.
 */
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

/** Every workspace member that declares a licence: 'packages/core' -> 'Apache-2.0'. */
function declaredLicences() {
  const found = new Map();
  for (const group of ['packages', 'apps']) {
    let entries;
    try {
      entries = readdirSync(join(__dirname, group), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const manifest = readFileSync(
          join(__dirname, group, entry.name, 'package.json'),
          'utf8',
        );
        const { license } = JSON.parse(manifest);
        if (typeof license === 'string') found.set(`${group}/${entry.name}`, license);
      } catch {
        // No manifest, or an unreadable one: not a workspace member we can judge.
      }
    }
  }
  return found;
}

const LICENCES = declaredLicences();

// A gate reporting zero fails instead of passing. If the scan breaks - a moved
// directory, a rename, a permission problem - every list below goes empty and
// the licence rule silently matches nothing. Throwing here makes `depcruise`
// exit non-zero, which is the only honest outcome: an unchecked boundary is a
// failure, not a pass. This has already happened three times in this project.
if (LICENCES.size < 2) {
  throw new Error(
    `boundaries: the manifest scan found ${LICENCES.size} licensed workspace ` +
      `package(s), so the licence rule would be vacuous. Fix the scan in ` +
      `.dependency-cruiser.cjs rather than letting the gate pass.`,
  );
}

const dirsWhere = (predicate) =>
  [...LICENCES].filter(([, licence]) => predicate(licence)).map(([dir]) => dir);

/** Apache-2.0 and anything else permissive we may add: the engine. */
const PERMISSIVE_DIRS = dirsWhere((l) => l === 'Apache-2.0');
/** AGPL: the app layer. Linking it from the engine would relicense the engine. */
const COPYLEFT_DIRS = dirsWhere((l) => l.startsWith('AGPL'));

if (PERMISSIVE_DIRS.length === 0 || COPYLEFT_DIRS.length === 0) {
  throw new Error(
    `boundaries: expected both permissive and AGPL workspace packages, got ` +
      `${PERMISSIVE_DIRS.length} and ${COPYLEFT_DIRS.length}. If the licence ` +
      `split genuinely changed, update this file deliberately; otherwise the ` +
      `scan is broken and the rule below checks nothing.`,
  );
}

/** `^(?:a|b)/` - the trailing slash stops `core` from matching `core-extra`. */
const under = (dirs) => `^(?:${dirs.join('|')})/`;

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment:
        'Circular dependencies make load order undefined and reasoning impossible.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      /**
       * An import that resolves to nothing is an import no path rule can see:
       * dependency-cruiser records it as `couldNotResolve` and every `to.path`
       * below quietly fails to match. That is how an undeclared
       * `@mapora/render` import sat in the Apache CLI while this gate
       * reported no violations. An unresolvable import is therefore an error in
       * its own right, independent of what it points at.
       */
      name: 'not-to-unresolvable',
      comment:
        'This import does not resolve. Declare the dependency - an unresolvable import is invisible to every other rule here.',
      severity: 'error',
      from: {},
      // A Vite plugin's virtual module is made by the build, not found on disk.
      to: { couldNotResolve: true, pathNot: '^virtual:' },
    },
    {
      name: 'core-no-node-builtins',
      comment: 'packages/core is pure: no I/O. See docs/01-architecture.md.',
      severity: 'error',
      from: { path: '^packages/core/src' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'core-no-crdt',
      comment: 'core must not know a CRDT exists; the adapter owns that boundary.',
      severity: 'error',
      from: { path: '^packages/core/src' },
      to: { path: '(^packages/crdt|loro-crdt)' },
    },
    {
      name: 'core-depends-only-on-schema',
      comment: 'core may depend on schema and nothing else in the workspace.',
      severity: 'error',
      from: { path: '^packages/core/src' },
      to: { path: '^packages/(?!core/|schema/)' },
    },
    {
      name: 'schema-depends-on-nothing',
      comment: 'schema is the root of the graph and has zero dependencies.',
      severity: 'error',
      from: { path: '^packages/schema/src' },
      to: { path: '^packages/(?!schema/)' },
    },
    {
      /**
       * Covers apps as well as packages, which is why `gate:boundaries` cruises
       * both. `apps/cli` is Apache-2.0 and interop-only; it reaching the
       * renderer would make the conversion tool AGPL, and a conversion tool
       * anyone can use regardless of their own licensing is the point of the
       * split. See docs/06-licensing.md.
       */
      name: 'permissive-must-not-depend-on-agpl',
      comment:
        `An Apache-2.0 package may not depend on AGPL code - that relicenses it. ` +
        `Permissive here: ${PERMISSIVE_DIRS.join(', ')}. AGPL: ${COPYLEFT_DIRS.join(', ')}.`,
      severity: 'error',
      from: { path: under(PERMISSIVE_DIRS) },
      to: { path: under(COPYLEFT_DIRS) },
    },
    {
      name: 'engine-must-not-depend-on-apps',
      comment: 'Nothing in packages/ may depend on an app.',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'no-orphan-modules',
      comment: 'Unreachable module - delete it or wire it up.',
      severity: 'warn',
      from: {
        orphan: true,
        pathNot: [
          '\\.d\\.ts$',
          '(^|/)index\\.ts$',
          // Config files are loaded by a tool, never imported. They are orphans
          // by definition, and reporting them trains you to skim past the
          // warnings that matter.
          '\\.config\\.(ts|js|cjs|mjs)$',
          // Templates are read by a build as TEXT and filled in - the web app's
          // service worker is generated from one. Never imported, by design.
          '\\.template\\.(ts|js)$',
          // The HTML export's viewer: a build of its own starts from it
          // (packages/ui/viewer-plugin.ts), so nothing imports it.
          '^packages/ui/src/viewer/viewer\\.ts$',
        ],
      },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // Build output is not source. Cruising `apps/*/dist` reports the bundle as
    // an orphan module every time, which is true and useless - and a gate that
    // cries wolf gets ignored, taking the real findings with it.
    exclude: { path: '(^|/)(dist|target)/' },
    tsConfig: { fileName: 'tsconfig.base.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'default'],
      extensions: ['.ts', '.js', '.json'],
    },
    reporterOptions: { text: { highlightFocused: true } },
  },
};
