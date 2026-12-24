/**
 * Installs the npm package the way a person would - globally, into a throwaway
 * folder - and uses it: makes a map, checks it, and talks to it as an agent.
 * See ADR-0042.
 *
 *     node scripts/try-package.mjs apps/cli/dist     the built folder, or
 *     node scripts/try-package.mjs mapora-0.1.0.tgz  the file npm would get
 *
 * Needs nothing but Node and npm, so it also runs where this repository's own
 * tools are not installed. Allows nothing and changes no permission list.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const windows = process.platform === 'win32';
const given = resolve(process.argv[2] ?? 'apps/cli/dist');
const work = mkdtempSync(join(tmpdir(), 'mapora-package-'));
const prefix = join(work, 'installed');
const project = join(work, 'project');
mkdirSync(prefix);
mkdirSync(project);

const env = {
  ...process.env,
  PATH: `${windows ? prefix : join(prefix, 'bin')}${delimiter}${process.env.PATH}`,
  npm_config_cache: join(work, 'cache'),
  npm_config_update_notifier: 'false',
  npm_config_audit: 'false',
  npm_config_fund: 'false',
};
// Through a shell on Windows, where npm and an installed command are .cmd
// files. Only words of our own reach it, quoted.
const quoted = (args) => (windows ? args.map((a) => `"${a}"`) : args);
const run = (command, args, cwd = project) =>
  execFileSync(command, quoted(args), { cwd, env, shell: windows, encoding: 'utf8' });

/** What an agent's client does: start the server, ask, read the answers. */
async function ask(requests) {
  const args = ['mcp', '--agent', 'tryout'];
  const server = spawn('mapora', quoted(args), {
    cwd: project,
    env,
    shell: windows,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let out = '';
  server.stdout.setEncoding('utf8').on('data', (text) => (out += text));
  requests.forEach((request, i) =>
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, ...request })}\n`),
  );
  server.stdin.end();
  const code = await new Promise((done, failed) =>
    server.on('close', done).on('error', failed),
  );
  assert.equal(code, 0, 'the server ends cleanly when its client goes');
  return out
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).result);
}

try {
  let file = given;
  if (!given.endsWith('.tgz')) {
    const [packed] = JSON.parse(
      run('npm', ['pack', '--json', '--pack-destination', work], given),
    );
    file = join(work, packed.filename);
  }
  run('npm', ['install', '--global', '--prefix', prefix, '--offline', file]);

  const modules = join(prefix, ...(windows ? [] : ['lib']), 'node_modules');
  assert.deepEqual(
    readdirSync(modules).filter((name) => !name.startsWith('.')),
    ['mapora'],
  );
  const inside = join(modules, 'mapora');
  assert.deepEqual(readdirSync(inside).sort(), [
    'LICENSE',
    'README.md',
    'THIRD-PARTY-NOTICES.md',
    'loro_wasm_bg.wasm',
    'mapora.js',
    'package.json',
  ]);
  const manifest = JSON.parse(readFileSync(join(inside, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'mapora');
  for (const key of ['dependencies', 'scripts', 'private'])
    assert.equal(manifest[key], undefined, `the package has no ${key}`);

  assert.equal(run('mapora', ['--version']).trim(), manifest.version);
  const made = run('mapora', ['new', 'docs/Garden.mapora']);
  // The line to copy starts the program they have.
  assert.match(made, /^ {2}mapora agents ".*Garden\.mapora" --allow-direct$/m);
  assert.match(run('mapora', ['validate', 'docs/Garden.mapora']), /schema: ok/);

  const [hello, { tools }, outline] = await ask([
    { method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'tools/list' },
    { method: 'tools/call', params: { name: 'get_outline', arguments: {} } },
  ]);
  assert.equal(hello.serverInfo.name, 'mapora');
  assert.ok(tools.some((tool) => tool.name === 'add_topics'));
  const text = outline.content[0].text;
  assert.match(text, /Garden/);
  const root = /\bt_[0-9a-z]{26}\b/.exec(text)?.[0];
  const rev = /rev[=: "]+([^\s">]+)/.exec(text)?.[1];
  assert.ok(root !== undefined && rev !== undefined, `an id and a rev in: ${text}`);
  const [added] = await ask([
    {
      method: 'tools/call',
      params: {
        name: 'add_topics',
        arguments: {
          parent: root,
          baseRev: rev,
          key: 'try-1',
          topics: [{ text: 'Rain barrels' }],
        },
      },
    },
  ]);
  assert.equal(added.isError, false, added.content[0].text);
  const saved = JSON.parse(
    readFileSync(join(project, 'docs', 'Garden.mapora', 'document.json'), 'utf8'),
  );
  // Nobody allowed this agent to write directly, so it could only suggest.
  assert.equal(saved.topics.length, 1);
  assert.equal(Object.values(saved.proposals)[0].by, 'agent:tryout');

  const once = run('npm', [
    'exec',
    '--yes',
    '--offline',
    '--package',
    file,
    '--',
    'mapora',
    'new',
    'Once.mapora',
  ]);
  assert.match(once, /^ {2}npx mapora agents /m);

  console.log(
    `the package works: mapora ${manifest.version}, Node ${process.version}, ${process.platform}`,
  );
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
