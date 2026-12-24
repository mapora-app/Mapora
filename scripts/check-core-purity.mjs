/**
 * Gate 1 - core purity.
 *
 * `packages/core` must be a pure function of its inputs: time, identity and
 * randomness arrive as explicit parameters. Import-level purity is enforced by
 * dependency-cruiser and by `lib: ["ES2023"]` with `types: []` in core's
 * tsconfig (which removes `window`, `document`, `fetch` and the Node globals).
 *
 * What that leaves is ambient non-determinism reached through globals that ARE
 * in ES2023. This script catches those. See docs/08-quality-gates.md.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath, not `.pathname`: a repository path containing a space arrives
// percent-encoded otherwise, so every lookup below silently misses and the gate
// passes having checked nothing. Found because the gate reported a count.
// See docs/08-quality-gates.md, "prove each gate bites".
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CORE_SRC = join(ROOT, 'packages', 'core', 'src');

/** Each pattern is non-deterministic: same inputs, different results. */
const FORBIDDEN = [
  { re: /\bDate\.now\s*\(/g, why: 'pass the timestamp in as a parameter' },
  { re: /\bnew\s+Date\s*\(\s*\)/g, why: 'pass the timestamp in as a parameter' },
  { re: /\bMath\.random\s*\(/g, why: 'pass a seeded RNG or the id in as a parameter' },
  { re: /\bperformance\.now\s*\(/g, why: 'measure in the caller, not in core' },
  { re: /\bcrypto\.randomUUID\s*\(/g, why: 'mint ids in the caller and pass them in' },
  {
    re: /\bcrypto\.getRandomValues\s*\(/g,
    why: 'mint ids in the caller and pass them in',
  },
  { re: /\bprocess\./g, why: 'core knows nothing about its host' },
  { re: /\bglobalThis\b/g, why: 'core reads no globals' },
  { re: /\bIntl\./g, why: 'locale is ambient; resolve it in the caller' },
];

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // package not created yet - not a failure
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.ts')) yield p;
  }
}

const violations = [];
let scanned = 0;

for await (const file of walk(CORE_SRC)) {
  scanned++;
  const text = await readFile(file, 'utf8');
  const lines = text.split('\n');

  lines.forEach((line, i) => {
    // An explicit, reviewed exemption. Rare by design.
    if (line.includes('mapora-allow-impure')) return;
    // Don't flag mentions inside comments explaining the rule.
    const code = line.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '');
    for (const { re, why } of FORBIDDEN) {
      re.lastIndex = 0;
      if (re.test(code)) {
        violations.push({
          file: relative(ROOT, file).split(sep).join('/'),
          line: i + 1,
          text: line.trim(),
          why,
        });
      }
    }
  });
}

if (violations.length > 0) {
  console.error(`\n  core purity violated (${violations.length}):\n`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}`);
    console.error(`    ${v.text}`);
    console.error(`    -> ${v.why}\n`);
  }
  console.error('  See docs/01-architecture.md, "The rule that matters most".\n');
  process.exit(1);
}

// A gate that checked nothing must not report success. This is the whole
// lesson of the first run: two of three gates passed while scanning zero files.
if (scanned === 0) {
  console.error(`\n  core purity: scanned NO files under ${CORE_SRC}`);
  console.error(
    '  The gate is vacuous - fix the path or the glob, do not ignore this.\n',
  );
  process.exit(1);
}

console.log(`  core purity: ok (${scanned} file(s) scanned)`);
