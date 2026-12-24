/**
 * Gate 1 - dependency licence policy. See docs/06-licensing.md.
 *
 * The licence graph is a dependency graph: an Apache-2.0 package may not depend
 * on AGPL code. What is released under a licence stays released under it, which
 * is why this is a build failure rather than a review note.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath, not `.pathname`: see the note in check-core-purity.mjs.
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const PERMISSIVE = new Set([
  'MIT',
  'MIT-0',
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Unlicense',
  'CC0-1.0',
  'BlueOak-1.0.0',
  'Python-2.0',
]);

const COPYLEFT = new Set([
  'MPL-2.0',
  'LGPL-2.1',
  'LGPL-2.1-or-later',
  'LGPL-3.0',
  'LGPL-3.0-or-later',
  'GPL-2.0',
  'GPL-3.0',
  'GPL-3.0-or-later',
  'AGPL-3.0',
  'AGPL-3.0-only',
  'AGPL-3.0-or-later',
]);

/** What each of OUR package licences is allowed to depend on. */
function allowedFor(ownLicence) {
  if (ownLicence === 'Apache-2.0') return PERMISSIVE;
  if (ownLicence === 'AGPL-3.0' || ownLicence === 'AGPL-3.0-only')
    return new Set([...PERMISSIVE, ...COPYLEFT]);
  // Any other licence is held to the strictest: permissive only.
  return PERMISSIVE;
}

/** Accept an SPDX OR expression if any branch is allowed. */
function satisfies(spdx, allowed) {
  if (!spdx) return false;
  const branches = spdx
    .replace(/[()]/g, ' ')
    .split(/\s+OR\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  if (branches.length > 1) return branches.some((b) => satisfies(b, allowed));
  // An AND expression must have every part allowed.
  const parts = spdx
    .replace(/[()]/g, ' ')
    .split(/\s+AND\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length > 1) return parts.every((p) => allowed.has(p));
  return allowed.has(spdx.trim());
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

async function workspacePackages() {
  const found = [];
  for (const group of ['packages', 'apps']) {
    const base = join(ROOT, group);
    let entries;
    try {
      entries = await readdir(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const manifest = join(base, e.name, 'package.json');
      const pkg = await readJson(manifest);
      if (pkg) found.push({ dir: join(base, e.name), manifest, pkg });
    }
  }
  return found;
}

/** Resolve a dependency's declared licence, searching up for pnpm hoisting. */
async function dependencyLicence(fromDir, name) {
  let dir = fromDir;
  for (let i = 0; i < 6; i++) {
    const pkg = await readJson(join(dir, 'node_modules', name, 'package.json'));
    if (pkg) return pkg.license ?? pkg.licenses?.[0]?.type ?? null;
    dir = join(dir, '..');
  }
  return null;
}

const problems = [];
const unknown = [];
let checkedExternal = 0;
let checkedWorkspace = 0;
let packagesSeen = 0;

const members = await workspacePackages();
/** '@mapora/render' -> 'AGPL-3.0-only', so a workspace edge can be judged. */
const workspaceLicences = new Map(members.map(({ pkg }) => [pkg.name, pkg.license]));

for (const { dir, manifest, pkg } of members) {
  packagesSeen++;
  const own = pkg.license;
  if (!own) {
    problems.push(`${relative(ROOT, manifest).split(sep).join('/')}: no "license" field`);
    continue;
  }
  const allowed = allowedFor(own);
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.peerDependencies ?? {}) };

  for (const [name, range] of Object.entries(deps)) {
    // Workspace edges, which this used to skip as "covered by its own row".
    // They are not. That row checks what `render` may depend on; nothing
    // checked that an Apache-2.0 package may depend on `render` in the first
    // place. dependency-cruiser was assumed to own the internal graph, and it
    // was only cruising `packages/` - so the one edge the whole licence split
    // exists to prevent was the one edge neither gate looked at.
    if (String(range).startsWith('workspace:')) {
      checkedWorkspace++;
      const declared = workspaceLicences.get(name);
      if (typeof declared !== 'string') {
        unknown.push(`${pkg.name} -> ${name} (workspace package declares no licence)`);
      } else if (!satisfies(declared, allowed)) {
        problems.push(`${pkg.name} (${own}) -> ${name} (${declared}) is not permitted`);
      }
      continue;
    }
    checkedExternal++;
    const dep = await dependencyLicence(dir, name);
    if (dep === null) {
      unknown.push(`${pkg.name} -> ${name} (not installed; run pnpm install)`);
    } else if (!satisfies(dep, allowed)) {
      problems.push(`${pkg.name} (${own}) -> ${name} (${dep}) is not permitted`);
    }
  }
}

// An unresolved licence is an UNCHECKED licence, so this fails rather than warns.
if (unknown.length > 0) {
  console.error(`\n  ${unknown.length} dependency licence(s) could not be resolved:\n`);
  for (const u of unknown) console.error(`    ${u}`);
  console.error(
    '\n  Run pnpm install, or fix the lookup. An unresolved licence is unchecked.\n',
  );
  process.exit(1);
}

if (problems.length > 0) {
  console.error(`\n  licence policy violated (${problems.length}):\n`);
  for (const p of problems) console.error(`    ${p}`);
  console.error('\n  See docs/06-licensing.md.\n');
  process.exit(1);
}

if (packagesSeen === 0) {
  console.error('\n  licences: found NO workspace packages. The gate is vacuous.\n');
  process.exit(1);
}

console.log(
  `  licences: ok (${packagesSeen} workspace package(s), ` +
    `${checkedWorkspace} workspace edge(s) and ${checkedExternal} external ` +
    `dependency licence(s) checked)`,
);
