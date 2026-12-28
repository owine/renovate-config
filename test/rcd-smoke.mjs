#!/usr/bin/env node
// Smoke test for the rcd version pinned in .mcp.json.
//
// WHY THIS EXISTS: renovate.json automerges rcd's non-major bumps, and rcd is
// a third-party server Claude Code runs with the maintainer's full access.
// Without this, a green check would say nothing about the version being merged.
// rcd is also still 0.x, where a minor may break things, so starting up is not
// enough: the answers are compared with known ones.
//
// In order, before anything from the package runs:
//   1. PROVENANCE. npm's SLSA attestation must name the upstream repo and its
//      release workflow, and its digest must match the downloaded tarball. A
//      release pushed with a stolen npm token has no such attestation. The
//      signature itself is npm's check (made at publish), not repeated here.
//   2. SELF-CONTAINED. No runtime dependencies and no install scripts: `npx`
//      would fetch or run those, and nothing here would have looked at them.
// Then, over MCP, with an environment that holds no CI variables:
//   3. KNOWN ANSWERS on small inline configs, not on this repo's presets, so a
//      preset edit can't change the expected values.
//   4. This repo's presets, through scripts/rcd-flatten.mjs, are accepted.
//
// Needs the network (registry.npmjs.org) and `tar`, but no npm, which the CI
// container lacks. validate.yml runs it only when a file it covers changed, so
// a registry outage can't block unrelated PRs.
//
// Exit 1: do not merge this version. Exit 2: the test could not run (registry
// unreachable, pin not found, Renovate dist moved).
//
// Locally:  RENOVATE_DIST=./node_modules/renovate/dist node test/rcd-smoke.mjs [VERSION]
//   VERSION overrides the pin, to try a release before Renovate proposes it.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = '@renovate-config-debugger/cli';
const SOURCE = { repository: 'https://github.com/secustor/renovate-config-debugger', path: '.github/workflows/release.yml', ref: 'refs/heads/main' };
const REGISTRY = 'https://registry.npmjs.org';
const DIST = process.env.RENOVATE_DIST ?? '/usr/local/renovate/dist';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const work = mkdtempSync(join(tmpdir(), 'rcd-smoke-'));
let server;
process.on('exit', () => {
  server?.kill('SIGKILL');
  rmSync(work, { recursive: true, force: true });
});
const cannotRun = (msg) => {
  console.error(`\nCannot run the rcd smoke test: ${msg}\n`);
  process.exit(2);
};
const failures = [];
let checks = 0;
const check = (name, problem) => {
  checks++;
  if (problem) failures.push(`${name}\n    ${problem}`);
  else console.log(`  ok  ${name}`);
};
const finish = () => {
  if (failures.length) {
    console.error(`\n${failures.length} failure(s) for ${PKG}@${version}:\n`);
    for (const f of failures) console.error(`  FAIL ${f}\n`);
    console.error('Do not merge this version. Read its release notes; if the new behavior is\nright, update the expectation here and say why in the commit message.\n');
    process.exit(1);
  }
  console.log(`\n${checks} checks passed for ${PKG}@${version}`);
  process.exit(0);
};

// ---------------------------------------------------------------------------
// The pin, and the tarball npx would download for it
// ---------------------------------------------------------------------------
const args = JSON.parse(readFileSync(join(ROOT, '.mcp.json'), 'utf8')).mcpServers?.rcd?.args ?? [];
const pin = args.find((a) => a.startsWith(`${PKG}@`));
if (!pin) cannotRun(`.mcp.json has no "rcd" server pinned as ${PKG}@X.Y.Z`);
const version = process.argv[2] ?? pin.slice(PKG.length + 1);
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) cannotRun(`"${version}" is not an exact version`);

// A 404 is an answer (null); anything else that fails is retried, then exit 2.
async function get(url, as) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 2000 * attempt));
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (res.status === 404) return null;
      if (res.ok) return as === 'json' ? await res.json() : Buffer.from(await res.arrayBuffer());
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
  }
  return cannotRun(`${url}: ${last}`);
}
const name = PKG.replace('/', '%2f');
const tarball = await get(`${REGISTRY}/${PKG}/-/cli-${version}.tgz`);
if (!tarball) cannotRun(`${PKG}@${version} is not on the registry`);

{
  const found = await get(`${REGISTRY}/-/npm/v1/attestations/${name}@${version}`, 'json');
  const slsa = found?.attestations?.find((a) => a.predicateType?.startsWith('https://slsa.dev/provenance/'));
  let problem;
  if (!slsa) problem = 'no SLSA provenance: this release was not published by a CI workflow';
  else {
    const statement = JSON.parse(Buffer.from(slsa.bundle.dsseEnvelope.payload, 'base64').toString('utf8'));
    const digest = createHash('sha512').update(tarball).digest('hex');
    const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow ?? {};
    const wrong = Object.entries(SOURCE).filter(([k, v]) => workflow[k] !== v);
    if (!statement.subject?.some((s) => s.digest?.sha512 === digest)) problem = `the attested digest is not the tarball's (${digest.slice(0, 16)}…)`;
    else if (wrong.length) problem = wrong.map(([k, v]) => `built from ${k} ${workflow[k]}, want ${v}`).join('\n    ');
  }
  check('provenance: built by the upstream release workflow, digest matches', problem);
}

writeFileSync(join(work, 'cli.tgz'), tarball);
const dir = join(work, 'cli');
mkdirSync(dir);
execFileSync('tar', ['-xzf', join(work, 'cli.tgz'), '-C', dir, '--strip-components=1']);
const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
{
  const deps = ['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((k) => Object.keys(manifest[k] ?? {}));
  const hooks = ['preinstall', 'install', 'postinstall'].filter((h) => manifest.scripts?.[h]);
  const wrong = [];
  if (deps.length) wrong.push(`npx would also install ${deps.join(', ')}`);
  if (hooks.length) wrong.push(`npx would run its ${hooks.join(', ')} script`);
  check('self-contained: no dependencies, no install scripts', wrong.join('; '));
}
// Never start a package that failed either check.
if (failures.length) finish();

// ---------------------------------------------------------------------------
// The server, driven the way Claude Code drives it (JSON-RPC over stdio)
// ---------------------------------------------------------------------------
const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.rcd;
if (!bin) {
  check('the package still has an `rcd` command', `bin is ${JSON.stringify(manifest.bin)}`);
  finish();
}
const home = join(work, 'home');
mkdirSync(home);
server = spawn(process.execPath, [join(dir, bin), 'mcp'], {
  cwd: home,
  env: { PATH: process.env.PATH, HOME: home },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let stderr = '';
server.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
const died = (why) => {
  check('the MCP server starts and answers', `${why}\n    ${stderr.trim().replace(/\n/g, '\n    ')}`);
  finish();
};
server.on('error', (err) => died(err.message));
server.on('exit', (code, signal) => died(`it exited early (${signal ?? code})`));
server.stdin.on('error', () => {}); // the exit handler reports it

let nextId = 0;
let buffered = '';
const waiting = new Map();
server.stdout.setEncoding('utf8');
server.stdout.on('data', (d) => {
  buffered += d;
  const lines = buffered.split('\n');
  buffered = lines.pop();
  for (const line of lines.filter((l) => l.trim())) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      died(`stdout carries something other than JSON-RPC: ${line.slice(0, 200)}`);
    }
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  }
});
const send = (msg) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
const rpc = (method, params) => new Promise((resolve) => {
  const id = ++nextId;
  const timer = setTimeout(() => died(`no answer to ${method} ${params?.name ?? ''} in 60s`), 60_000);
  waiting.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
  send({ id, method, params });
});
// `error` holds a refused call's message, so each check can report it.
const call = async (tool, toolArgs) => {
  const { result, error } = await rpc('tools/call', { name: tool, arguments: toolArgs });
  if (error || result?.isError) return { error: error?.message ?? result.content?.[0]?.text ?? 'unknown error' };
  try {
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  } catch (err) {
    return { error: `unreadable answer: ${err.message}` };
  }
};

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rcd-smoke', version: '1' } });
send({ method: 'notifications/initialized' });
check('the MCP server starts and reports the pinned version', init.result?.serverInfo?.version === version ? '' : `serverInfo ${JSON.stringify(init.result?.serverInfo ?? init.error)}`);
{
  // The tools CLAUDE.md tells agents to use.
  const tools = (await rpc('tools/list', {})).result?.tools?.map((t) => t.name) ?? [];
  const missing = ['run_config', 'simulate', 'simulate_group', 'compare_simulations'].filter((t) => !tools.includes(t));
  check('the tools CLAUDE.md names still exist', missing.length ? `missing ${missing.join(', ')}` : '');
}

// ---------------------------------------------------------------------------
// Known answers
// ---------------------------------------------------------------------------
const config = (automerge) => JSON.stringify({
  semanticCommits: 'enabled',
  semanticCommitScope: null,
  separateMultipleMajor: true,
  packageRules: [
    { matchPackageNames: ['*'], semanticCommitType: 'deps', groupName: 'bundle', automerge },
    { matchManagers: ['github-actions'], semanticCommitType: 'ci' },
    { matchUpdateTypes: ['major'], automerge: false },
  ],
});
const npm = (depName, updateType, currentValue, newValue) => ({ depName, packageName: depName, datasource: 'npm', manager: 'npm', depType: 'dependencies', packageFile: 'package.json', updateType, currentValue, newValue });
const action = { depName: 'actions/checkout', packageName: 'actions/checkout', datasource: 'github-tags', manager: 'github-actions', depType: 'action', packageFile: '.github/workflows/ci.yml', updateType: 'minor', currentValue: 'v7.0.0', newValue: 'v7.1.0' };

const on = await call('run_config', { content: config(true) });
const off = await call('run_config', { content: config(false) });
check('run_config accepts a valid config', on.accepted === true && off.accepted === true ? '' : JSON.stringify([on, off]).slice(0, 600));
{
  // Without this, `accepted` could be true for everything.
  const bad = await call('run_config', { content: '{"packageRules":[{"matchPackageNames":["*"],"noSuchOption":1}]}' });
  check('run_config reports an unknown option', bad.accepted === false || bad.errors?.length || bad.warnings?.length ? '' : JSON.stringify(bad).slice(0, 600));
}
if (!on.runId || !off.runId) finish();

const final = (sim) => sim.finalDependencyConfig ?? {};
{
  const minor = await call('simulate', { runId: on.runId, dep: npm('a', 'minor', '1.0.0', '1.1.0') });
  const major = await call('simulate', { runId: on.runId, dep: npm('a', 'major', '1.0.0', '2.0.0') });
  const got = [minor, major].map((s) => [final(s).groupName, final(s).automerge]);
  check('simulate: a later rule wins (minor automerges, major does not)', JSON.stringify(got) === '[["bundle",true],["bundle",false]]' ? '' : `[groupName, automerge] ${JSON.stringify(got)} ${minor.error ?? major.error ?? ''}`);
}
{
  const dep = npm('a', 'minor', '1.0.0', '1.1.0');
  const edit = await call('compare_simulations', { runId: off.runId, runIdB: on.runId, dep });
  const same = await call('compare_simulations', { runId: on.runId, runIdB: on.runId, dep });
  const got = [edit, same].map((d) => d.error ?? d.configDelta?.map(({ key, a, b }) => [key, a, b]));
  check('compare_simulations: reports exactly the option an edit changed', JSON.stringify(got) === '[[["automerge",false,true]],[]]' ? '' : `[edited, unchanged] ${JSON.stringify(got)}`);
}
const branches = (g) => (g.groups ?? []).map((b) => b.branchName).sort();
{
  // Renovate ranks `ci` and leaves `deps` unranked, so `ci` wins in any order
  // (test/commit-types.mjs has the real engine's version of this).
  const deps = [npm('a', 'minor', '1.0.0', '1.1.0'), action];
  const got = [];
  for (const order of [deps, deps.toReversed()]) {
    const g = await call('simulate_group', { runId: on.runId, deps: order });
    got.push(g.error ?? (g.groups ?? []).map((b) => b.rendered?.titles?.map((t) => t.prTitle)).flat().join(' | '));
  }
  check('simulate_group: a ci + deps branch is titled ci, in either order', got.every((t) => /^ci: [^|]+$/.test(t)) ? '' : JSON.stringify(got));
}
{
  const g = await call('simulate_group', { runId: on.runId, deps: [npm('a', 'major', '4.0.0', '5.0.0'), npm('b', 'major', '6.0.0', '7.0.0')] });
  check('simulate_group: separateMultipleMajor splits a group by major', JSON.stringify(branches(g)) === '["renovate/major-5-bundle","renovate/major-7-bundle"]' ? '' : `${JSON.stringify(branches(g))} ${g.error ?? ''}`);
}

// ---------------------------------------------------------------------------
// This repo's presets, the way CLAUDE.md says to feed them
// ---------------------------------------------------------------------------
for (const chain of ['default,automerge,node,docker,alpine', 'default,automerge,python,go,docker', 'default,automerge,node,mcp']) {
  let flat;
  try {
    flat = execFileSync(process.execPath, [join(ROOT, 'scripts/rcd-flatten.mjs'), chain], { env: { ...process.env, RENOVATE_DIST: DIST }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    cannotRun(`scripts/rcd-flatten.mjs ${chain} failed: ${err.stderr || err.message}`);
  }
  const run = await call('run_config', { content: flat });
  check(`presets accepted: ${chain}`, run.accepted === true && !run.errors?.length ? '' : JSON.stringify(run.errors?.length ? run.errors : run).slice(0, 1000));
}
finish();
