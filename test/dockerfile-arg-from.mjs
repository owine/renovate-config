#!/usr/bin/env node
// Behavior tests for a Dockerfile base image held in a global ARG:
//
//   ARG NODE_IMAGE=node:26.13.1-alpine@sha256:…
//   FROM ${NODE_IMAGE} AS node-toolchain
//
// WHY THIS EXISTS: no preset rule supports this pattern, and none is needed.
// Renovate's dockerfile manager substitutes the ARG default into the FROM and
// extracts the same dep a literal `FROM node:…` gives (depName `node`), with
// the ARG line as its replaceString. Every name-keyed rule in the presets
// (toolchain-versions, the alpine gates, the dockerfile-bases negation, the
// node versioning rule, pinDigests) therefore applies unchanged. That only
// holds while the extractor keeps resolving the ARG to the bare image name, so
// this pins it: each ARG-form dep must get the SAME rule outcome as its
// literal twin through each consumer chain, and auto-replace must rewrite only
// the ARG line. `renovate-config-validator --strict` cannot see any of this.
//
// It also pins the shapes README documents as unsupported (no default, a
// stage-scoped ARG, a version spliced into a tag) and the frozen OS suffix of
// dual-version tags (`-alpine3.22`, `-noble`), so the README is revisited if
// Renovate's behavior changes.
//
// Same approach as go-runtime.mjs: the real dockerfile extractor, regex
// customManager extractor, package-rule engine, docker versioning, branch
// builder and auto-replacer out of the Renovate dist the validate workflow's
// container ships.
//
// Locally:  npm i renovate && RENOVATE_DIST=./node_modules/renovate/dist node test/dockerfile-arg-from.mjs

import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIST = process.env.RENOVATE_DIST ?? '/usr/local/renovate/dist';
const HERE = dirname(fileURLToPath(import.meta.url));

const load = async (rel) => {
  const path = join(DIST, rel);
  try {
    return await import(pathToFileURL(path).href);
  } catch (err) {
    console.error(
      `\nCannot import Renovate's dist at ${path}\n` +
        `  ${err.message}\n\n` +
        `This is a LAYOUT problem, not a config problem: the Renovate release this\n` +
        `runs against has moved or renamed that module. If a Renovate image bump\n` +
        `brought you here, the presets are probably fine — repoint the import and\n` +
        `re-run. Set RENOVATE_DIST to test against a different install.\n`,
    );
    process.exit(2);
  }
};

const { extractPackageFile } = await load('modules/manager/dockerfile/extract.js');
const { defaultConfig: dockerfileDefaults } = await load('modules/manager/dockerfile/index.js');
const { extractPackageFile: extractRegex } = await load('modules/manager/custom/regex/index.js');
const { normalizeDepNames } = await load('workers/repository/extract/manager-files.js');
const { applyPackageRules } = await load('util/package-rules/index.js');
const { api: dockerVersioning } = await load('modules/versioning/docker/index.js');
const { generateBranchConfig } = await load('workers/repository/updates/generate.js');
const { doAutoReplace } = await load('workers/repository/update/branch/auto-replace.js');
const { matchRegexOrGlobList } = await load('util/string-match.js');
const { GlobalConfig } = await load('config/global.js');
const { init } = await load('logger/index.js');
await init();

// doAutoReplace confirms its rewrite by re-extracting through the manager, and
// writes through writeLocalFile, so it needs a real localDir.
const workspace = mkdtempSync(join(tmpdir(), 'renovate-arg-from-'));
GlobalConfig.set({ localDir: workspace });
process.on('exit', () => rmSync(workspace, { recursive: true, force: true }));

const preset = (f) => JSON.parse(readFileSync(join(HERE, '..', f), 'utf8'));
const fixture = (f) => readFileSync(join(HERE, 'fixtures', f), 'utf8');
const def = preset('default.json');

const failures = [];
const fail = (name, msg) => failures.push(`${name}\n    ${msg.replace(/\n/g, '\n    ')}`);
let checks = 0;
const ok = (name) => console.log(`  ok  ${name}`);

// Consumer chains. doc-scanner and house-manager are the node + :alpine shape
// (default, automerge, node, docker, alpine). The second drops :alpine, so the
// node gate's absence is checked too. The third extends :alpine BEFORE :node
// (claude-terminal-home-assistant), so a later preset re-enabling automerge
// would show up there.
const consumers = {
  'node + alpine (doc-scanner, house-manager)': ['automerge.json', 'node.json', 'docker.json', 'alpine.json'],
  'node, no alpine': ['automerge.json', 'node.json', 'docker.json'],
  'alpine before node (claude-terminal-home-assistant)': ['automerge.json', 'python.json', 'docker.json', 'alpine.json', 'node.json', 'home-assistant.json'],
};
const consumerConfig = (files) => ({
  internalChecksFilter: 'strict', // Renovate's global default
  rangeStrategy: def.rangeStrategy,
  minimumReleaseAge: def.minimumReleaseAge,
  minimumReleaseAgeBehaviour: def.minimumReleaseAgeBehaviour,
  packageRules: [...def.packageRules, ...files.flatMap((f) => preset(f).packageRules)],
});

const extract = async (file) => (await extractPackageFile(fixture(file), 'Dockerfile', {}))?.deps ?? [];
const IDENTITY = ['depName', 'packageName', 'datasource', 'currentValue', 'currentDigest', 'depType', 'skipReason'];
const identity = (d) => Object.fromEntries(IDENTITY.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));
const short = (d) => `${d.depName ?? '(none)'}:${d.currentValue ?? ''}${d.currentDigest ? '@' + d.currentDigest.slice(7, 11) + '…' : ''}${d.skipReason ? ' skip=' + d.skipReason : ''}`;

// ---------------------------------------------------------------------------
// The fixtures are never live to this repo's own Renovate
//
// `.Dockerfile.txt` on purpose: the dockerfile manager matches any path ending
// in `.Dockerfile`, and Renovate's built-in `**/test/**` ignore is the only
// other thing standing between a bare `x.Dockerfile` here and a real PR
// bumping a frozen fixture.
// ---------------------------------------------------------------------------
const fixtures = readdirSync(join(HERE, 'fixtures')).filter((f) => f.startsWith('arg-from-'));
{
  checks++;
  const name = 'fixtures: no Dockerfile manager or preset customManager file pattern matches them';
  const patterns = [
    ['dockerfile (built-in)', dockerfileDefaults.managerFilePatterns],
    ...readdirSync(join(HERE, '..'))
      .filter((f) => f.endsWith('.json'))
      .flatMap((f) => (preset(f).customManagers ?? []).map((m, i) => [`${f} customManagers[${i}]`, m.managerFilePatterns])),
  ];
  const wrong = [];
  for (const [label, list] of patterns) {
    for (const f of fixtures) if (matchRegexOrGlobList(`test/fixtures/${f}`, list)) wrong.push(`${label} matches test/fixtures/${f}`);
  }
  if (!matchRegexOrGlobList('Dockerfile', dockerfileDefaults.managerFilePatterns)) wrong.push('control: the built-in pattern no longer matches `Dockerfile`');
  if (fixtures.length < 8) wrong.push(`found only ${fixtures.length} arg-from-* fixtures`);
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}

// ---------------------------------------------------------------------------
// Extraction: the ARG form is the literal form's dep
// ---------------------------------------------------------------------------
const argDeps = await extract('arg-from-images.Dockerfile.txt');
const litDeps = await extract('arg-from-images-literal.Dockerfile.txt');
const IMAGES = [
  'node:26.12.1-alpine',
  'docker.io/library/node:26.12.1-alpine',
  'postgres:18.1-alpine3.22',
  'mariadb:12.0.2-noble',
  'redis:8.2.3-alpine3.22',
  'alpine:3.23.2',
];
{
  checks++;
  const name = 'extraction: each `FROM ${VAR}` resolves to the same dep as its literal twin';
  const wrong = [];
  const got = argDeps.map((d) => `${d.depName}:${d.currentValue}`);
  if (JSON.stringify(got) !== JSON.stringify(IMAGES)) wrong.push(`ARG form extracted ${JSON.stringify(got)}\nexpected ${JSON.stringify(IMAGES)}`);
  for (let i = 0; i < Math.max(argDeps.length, litDeps.length); i++) {
    const [a, l] = [identity(argDeps[i] ?? {}), identity(litDeps[i] ?? {})];
    if (JSON.stringify(a) !== JSON.stringify(l)) wrong.push(`#${i}: ARG ${JSON.stringify(a)}\n    literal ${JSON.stringify(l)}`);
    else if (!a.currentDigest || a.datasource !== 'docker' || a.skipReason) wrong.push(`#${i}: ${short(a)} is not a tracked docker dep with a digest`);
  }
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(`${name} (${argDeps.length} images)`);
}
if (argDeps.length !== IMAGES.length || litDeps.length !== IMAGES.length) {
  console.error(`\ndockerfile extraction returned ${argDeps.length}/${litDeps.length} deps, expected ${IMAGES.length}; the checks below cannot bind.\n`);
  for (const f of failures) console.error(`  FAIL ${f}\n`);
  process.exit(2);
}
{
  checks++;
  const name = "extraction: each ARG-form dep's replaceString is exactly its own ARG line";
  const lines = fixture('arg-from-images.Dockerfile.txt').split('\n');
  const wrong = argDeps
    .map((d) => [d, lines.filter((l) => l === d.replaceString)])
    .filter(([d, hits]) => hits.length !== 1 || !hits[0].startsWith('ARG '))
    .map(([d]) => `${short(d)}: replaceString ${JSON.stringify(d.replaceString)}`);
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}

// Only the intended managers may claim an image ARG line. node.json's
// `ARG PNPM_VERSION` manager takes only its own line; docker.json's npm-install
// manager and the yarn one take nothing. alpine.json's `alpine line` manager
// claims each digest-pinned `-alpineX.Y` ARG by design: its dep owns the
// suffix while the dockerfile dep owns the app version, on separate branches
// (test/alpine-line.mjs covers that pair). A floating `-alpine` ARG is not its.
const dockerfileCustomManagers = ['docker.json', 'node.json', 'alpine.json'].flatMap((f) =>
  (preset(f).customManagers ?? [])
    .filter((m) => matchRegexOrGlobList('Dockerfile', m.managerFilePatterns))
    .map((m) => ({ ...m, from: f })),
);
const customDeps = dockerfileCustomManagers.flatMap(
  // normalizeDepNames backfills packageName from depName, as Renovate's
  // extract phase does before any packageRule sees the dep.
  (m) =>
    (extractRegex(fixture('arg-from-images.Dockerfile.txt'), 'Dockerfile', m)?.deps ?? []).map((d) => {
      normalizeDepNames(d);
      return { ...d, manager: 'regex', packageFile: 'Dockerfile' };
    }),
);
{
  checks++;
  const name = 'extraction: only the intended customManagers claim ARG lines (`ARG PNPM_VERSION` → pnpm, `-alpineX.Y@digest` → alpine line)';
  const got = customDeps.map((d) => `${d.depName ?? d.depNameTemplate}@${d.currentValue} ${d.datasource}`);
  const want = ['pnpm@11.0.0 npm', 'postgres (alpine line)@18.1-alpine3.22 docker', 'redis (alpine line)@8.2.3-alpine3.22 docker'];
  if (dockerfileCustomManagers.length < 4) fail(name, `found only ${dockerfileCustomManagers.length} Dockerfile customManagers; expected the npm-install, pnpm, yarn and alpine line ones`);
  else if (JSON.stringify(got) !== JSON.stringify(want)) fail(name, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  else ok(name);
}
const pnpmArgDep = customDeps.find((d) => d.depName === 'pnpm');

// ---------------------------------------------------------------------------
// Rule parity: every update type, every consumer chain
//
// The whole resolved config is compared, minus the two fields that are SUPPOSED
// to differ (the ARG line vs the FROM reference). Anything a preset decides —
// group, automerge, labels, versioning, soak, schedule, commit type,
// pinDigests — must come out identical.
// ---------------------------------------------------------------------------
const UPDATE_TYPES = ['major', 'minor', 'patch', 'digest', 'pinDigest'];
const asDockerfile = (d) => ({ ...d, manager: 'dockerfile', packageFile: 'Dockerfile' });
const resolved = async (cfg, dep, updateType) => {
  const res = await applyPackageRules({ ...cfg, ...asDockerfile(dep), updateType });
  const { replaceString, autoReplaceStringTemplate, packageRules, ...rest } = res;
  return rest;
};
for (const [repo, files] of Object.entries(consumers)) {
  checks++;
  const name = `parity: ARG and literal FROM resolve identically for every image and update type (${repo})`;
  const cfg = consumerConfig(files);
  const wrong = [];
  for (let i = 0; i < argDeps.length; i++) {
    for (const updateType of UPDATE_TYPES) {
      const [a, l] = [await resolved(cfg, argDeps[i], updateType), await resolved(cfg, litDeps[i], updateType)];
      const keys = [...new Set([...Object.keys(a), ...Object.keys(l)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(l[k]));
      if (keys.length) wrong.push(`${short(argDeps[i])} ${updateType}: ${keys.map((k) => `${k} ARG=${JSON.stringify(a[k])} literal=${JSON.stringify(l[k])}`).join('; ')}`);
    }
  }
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}

// ---------------------------------------------------------------------------
// Named outcomes for the ARG form
//
// Parity alone would pass if both forms broke the same way, so the rules this
// pattern relies on are also asserted by name.
// ---------------------------------------------------------------------------
const dep = (depName) => argDeps.find((d) => d.depName === depName);
const expectations = (hasAlpine) => [
  // node.json toolchain-versions, NOT docker.json's dockerfile bases.
  ...['node', 'docker.io/library/node'].flatMap((n) => [
    { dep: n, updateType: 'minor', groupName: 'toolchain-versions', automerge: !hasAlpine, needsReview: hasAlpine, why: hasAlpine ? 'alpine.json gates node image minors' : 'automerges without :alpine' },
    { dep: n, updateType: 'patch', groupName: 'toolchain-versions', automerge: !hasAlpine, needsReview: hasAlpine, why: hasAlpine ? 'alpine.json gates node image patches' : 'automerges without :alpine' },
    { dep: n, updateType: 'digest', groupName: 'toolchain-versions', automerge: true, needsReview: false, why: 'digest refreshes are excluded from the node gate' },
  ]),
  // default.json's LTS-aware rule names the bare spelling only.
  { dep: 'node', updateType: 'minor', versioning: 'node', why: "default.json's node versioning rule" },
  // alpine.json's base-image minor gate.
  { dep: 'alpine', updateType: 'minor', groupName: hasAlpine ? 'alpine line' : 'dockerfile bases', automerge: !hasAlpine, needsReview: hasAlpine, why: hasAlpine ? 'alpine.json gates the alpine base minor' : 'no gate without :alpine' },
  { dep: 'alpine', updateType: 'patch', groupName: 'dockerfile bases', automerge: true, needsReview: false, why: 'an alpine patch stays on the line' },
  { dep: 'alpine', updateType: 'digest', groupName: 'dockerfile bases', automerge: true, needsReview: false, why: 'a digest refresh rides dockerfile bases' },
  // Service images: dockerfile bases, majors reviewed. Only the data tier
  // (postgres) is a runtime-major `breaking` candidate in docker.json, and the
  // BARE spelling must carry it too: the rule once named only
  // `docker.io/library/postgres`, so `FROM postgres:X` majors went unlabelled.
  ...['postgres', 'mariadb', 'redis'].flatMap((n) => [
    { dep: n, updateType: 'minor', groupName: 'dockerfile bases', automerge: true, needsReview: false, breaking: false, why: 'rides dockerfile bases' },
    { dep: n, updateType: 'digest', groupName: 'dockerfile bases', automerge: true, needsReview: false, why: 'digest refresh rides dockerfile bases' },
    { dep: n, updateType: 'major', automerge: false, needsReview: true, breaking: n === 'postgres', why: n === 'postgres' ? "default.json's major review + docker.json's runtime-major label" : "default.json's major review" },
  ]),
  // The runtime image's majors are `breaking` in both spellings.
  ...['node', 'docker.io/library/node'].map((n) => ({ dep: n, updateType: 'major', breaking: true, why: "docker.json's runtime-major label" })),
];
for (const [repo, files] of Object.entries(consumers)) {
  checks++;
  const hasAlpine = files.includes('alpine.json');
  const name = `named: groups, gates, versioning and pinDigests for the ARG form (${repo})`;
  const cfg = consumerConfig(files);
  const wrong = [];
  for (const e of expectations(hasAlpine)) {
    const res = await applyPackageRules({ ...cfg, ...asDockerfile(dep(e.dep)), updateType: e.updateType });
    const label = `${e.dep} ${e.updateType} (${e.why})`;
    if (e.groupName !== undefined && res.groupName !== e.groupName) wrong.push(`${label}: groupName ${JSON.stringify(res.groupName)}, expected ${JSON.stringify(e.groupName)}`);
    if (e.automerge !== undefined && res.automerge !== e.automerge) wrong.push(`${label}: automerge ${res.automerge}, expected ${e.automerge}`);
    if (e.needsReview !== undefined && !!res.addLabels?.includes('needs-review') !== e.needsReview) wrong.push(`${label}: addLabels ${JSON.stringify(res.addLabels)}`);
    if (e.breaking !== undefined && !!res.addLabels?.includes('breaking') !== e.breaking) wrong.push(`${label}: addLabels ${JSON.stringify(res.addLabels)}, expected ${e.breaking ? '' : 'no '}\`breaking\``);
    if (e.versioning !== undefined && res.versioning !== e.versioning) wrong.push(`${label}: versioning ${JSON.stringify(res.versioning)}, expected ${JSON.stringify(e.versioning)}`);
  }
  // The npm client `postgres` (postgres.js) shares the image's bare name; its
  // majors are ordinary library majors, not a data-tier change.
  {
    const res = await applyPackageRules({ ...cfg, manager: 'npm', datasource: 'npm', depName: 'postgres', packageName: 'postgres', depType: 'dependencies', packageFile: 'package.json', updateType: 'major' });
    if (res.addLabels?.includes('breaking')) wrong.push(`npm postgres (postgres.js) major: addLabels ${JSON.stringify(res.addLabels)}, expected no \`breaking\` (the label is for the docker image)`);
  }
  for (const d of argDeps) {
    const res = await applyPackageRules({ ...cfg, ...asDockerfile(d) });
    if (res.pinDigests !== true) wrong.push(`${short(d)}: pinDigests ${res.pinDigests}, expected true (default.json)`);
  }
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}

// ---------------------------------------------------------------------------
// toolchain-versions: the ARG-form node image shares one branch with .nvmrc,
// engines, packageManager and `ARG PNPM_VERSION`, and the :alpine gate holds
// the assembled branch.
// ---------------------------------------------------------------------------
const toolchainMembers = [
  [asDockerfile(dep('node')), 'Dockerfile (ARG NODE_IMAGE)'],
  [{ ...pnpmArgDep }, 'Dockerfile (ARG PNPM_VERSION)'],
  [{ manager: 'nvm', depName: 'node', packageName: 'node', datasource: 'node-version', packageFile: '.nvmrc' }, '.nvmrc'],
  [{ manager: 'npm', depType: 'engines', depName: 'node', packageName: 'node', datasource: 'node-version', packageFile: 'package.json' }, 'package.json engines'],
  [{ manager: 'npm', depType: 'packageManager', depName: 'pnpm', packageName: 'pnpm', datasource: 'npm', packageFile: 'package.json' }, 'package.json packageManager'],
];
for (const [repo, files] of Object.entries(consumers)) {
  for (const updateType of ['minor', 'patch']) {
    checks++;
    const automerge = !files.includes('alpine.json');
    const name = `toolchain-versions: ARG node image + .nvmrc + engines + pnpm on one branch, ${updateType} automerge ${automerge} (${repo})`;
    const cfg = consumerConfig(files);
    const wrong = [];
    const upgrades = [];
    for (const [d, label] of toolchainMembers) {
      const res = await applyPackageRules({ ...cfg, ...d, updateType });
      if (res.groupName !== 'toolchain-versions') wrong.push(`${label}: groupName ${JSON.stringify(res.groupName)}`);
      if (res.semanticCommitType !== 'deps') wrong.push(`${label}: typed ${res.semanticCommitType}:`);
      upgrades.push({ ...res, branchName: 'renovate/toolchain-versions', newVersion: '26.13.1' });
    }
    const branch = generateBranchConfig(upgrades);
    if (branch.upgrades.length !== toolchainMembers.length) wrong.push(`branch kept ${branch.upgrades.length} of ${toolchainMembers.length} upgrades`);
    if (branch.automerge !== automerge) wrong.push(`branch automerge ${branch.automerge}`);
    if (!!branch.addLabels?.includes('needs-review') === automerge) wrong.push(`branch addLabels ${JSON.stringify(branch.addLabels)}`);
    if (wrong.length) fail(name, wrong.join('\n'));
    else ok(name);
  }
}

// ---------------------------------------------------------------------------
// Auto-replace: exactly one line changes, and it is the ARG line
//
// Each case runs the real doAutoReplace (which re-extracts to confirm its own
// rewrite) the way the branch worker does: upgrades applied in turn, each to
// the previous one's output.
// ---------------------------------------------------------------------------
const NEW = (c) => `sha256:${c.repeat(64)}`;
const replaceCases = [
  ...[
    ['node', '26.13.1-alpine', 'minor'],
    ['docker.io/library/node', '26.13.1-alpine', 'minor'],
    ['postgres', '18.4-alpine3.22', 'minor'],
    ['mariadb', '12.3.3-noble', 'minor'],
    ['redis', '8.4.8-alpine3.22', 'minor'],
    ['alpine', '3.24.4', 'minor'],
  ].map(([depName, newValue, updateType]) => ({
    file: 'arg-from-images.Dockerfile.txt',
    why: `${depName} ${updateType} rewrites its ARG line`,
    pick: (deps) => [deps.findIndex((d) => d.depName === depName)],
    patch: { newValue, newDigest: NEW('a'), updateType },
    from: (d) => d.replaceString,
    to: (d) => d.replaceString.replace(`${d.currentValue}@${d.currentDigest}`, `${newValue}@${NEW('a')}`),
  })),
  {
    file: 'arg-from-images.Dockerfile.txt',
    why: 'a node digest refresh rewrites only the digest on the ARG line',
    pick: (deps) => [deps.findIndex((d) => d.depName === 'node')],
    patch: { newValue: '26.12.1-alpine', newDigest: NEW('b'), updateType: 'digest' },
    from: (d) => d.replaceString,
    to: (d) => d.replaceString.replace(d.currentDigest, NEW('b')),
  },
  {
    file: 'arg-from-no-braces.Dockerfile.txt',
    why: '`FROM $VAR` without braces rewrites its ARG line',
    pick: () => [0],
    patch: { newValue: '26.13.1-alpine', newDigest: NEW('a'), updateType: 'minor' },
    from: () => `ARG NODE_IMAGE=node:26.12.1-alpine@${NEW('1')}`,
    to: () => `ARG NODE_IMAGE=node:26.13.1-alpine@${NEW('a')}`,
  },
  {
    file: 'arg-from-shared.Dockerfile.txt',
    why: 'one ARG, two FROMs: both upgrades applied, one line changed',
    expectDeps: 2,
    pick: () => [0, 1],
    patch: { newValue: '26.13.1-alpine', newDigest: NEW('a'), updateType: 'minor' },
    from: () => `ARG NODE_IMAGE=node:26.12.1-alpine@${NEW('1')}`,
    to: () => `ARG NODE_IMAGE=node:26.13.1-alpine@${NEW('a')}`,
  },
  {
    file: 'arg-from-tag-only.Dockerfile.txt',
    why: 'a tag-only ARG gets its digest appended by pinDigest',
    pick: () => [0],
    patch: { newValue: '26.12.1-alpine', newDigest: NEW('c'), updateType: 'pinDigest', isPinDigest: true },
    from: () => 'ARG NODE_IMAGE=node:26.12.1-alpine',
    to: () => `ARG NODE_IMAGE=node:26.12.1-alpine@${NEW('c')}`,
  },
];

const changedLines = (before, after) => {
  // Walk the LONGER of the two, so a truncating rewrite cannot hide.
  const [b, a] = [before.split('\n'), after.split('\n')];
  return Array.from({ length: Math.max(b.length, a.length) }, (_, i) => [b[i], a[i]]).filter(([x, y]) => x !== y);
};
const applyInTurn = async (file, indices, patch) => {
  const content = fixture(file);
  writeFileSync(join(workspace, 'Dockerfile'), content);
  const deps = (await extractPackageFile(content, 'Dockerfile', {}))?.deps ?? [];
  let current = content;
  for (const depIndex of indices) {
    const upgrade = { ...asDockerfile(deps[depIndex]), depIndex, baseDeps: deps, ...patch };
    current = await doAutoReplace(upgrade, current, false, depIndex === indices[0]);
  }
  return { content, current, deps };
};

for (const c of replaceCases) {
  checks++;
  const name = `auto-replace: ${c.file} — ${c.why}`;
  try {
    const deps = (await extractPackageFile(fixture(c.file), 'Dockerfile', {}))?.deps ?? [];
    const indices = c.pick(deps);
    if (c.expectDeps && deps.length !== c.expectDeps) {
      fail(name, `extracted ${deps.length} deps, expected ${c.expectDeps}: ${deps.map(short).join(', ')}`);
      continue;
    }
    if (indices.some((i) => i < 0 || !deps[i] || deps[i].skipReason)) {
      fail(name, `no tracked dep to update in ${deps.map(short).join(', ')}`);
      continue;
    }
    if (c.expectDeps && new Set(indices.map((i) => JSON.stringify(identity({ ...deps[i], depType: undefined })) + deps[i].replaceString)).size !== 1)
      fail(name, `the shared ARG's deps differ: ${indices.map((i) => JSON.stringify(deps[i])).join('\n')}`);
    const { content, current } = await applyInTurn(c.file, indices, c.patch);
    const changed = changedLines(content, current);
    const target = deps[indices[0]];
    if (changed.length !== 1) fail(name, `changed ${changed.length} line(s), expected 1\n${changed.map(([b, a]) => `- ${b ?? '(end of file)'}\n+ ${a ?? '(line removed)'}`).join('\n')}`);
    else if (changed[0][0] !== c.from(target) || changed[0][1] !== c.to(target))
      fail(name, `rewrote the wrong text\nexpected: ${c.from(target)}\n       -> ${c.to(target)}\ngot:      ${changed[0][0]}\n       -> ${changed[0][1]}`);
    else ok(name);
  } catch (err) {
    fail(name, `auto-replace threw: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Unsupported shapes (README, Consumer notes). These assert Renovate's CURRENT
// behavior, so a change upstream fails here and the README gets revisited.
// ---------------------------------------------------------------------------
{
  checks++;
  const name = 'unsupported: an ARG with no default, or an empty one, is skipped, never tracked';
  const got = (await extract('arg-from-no-default.Dockerfile.txt')).map((d) => `${d.depName ?? '(none)'} skip=${d.skipReason}`);
  const want = ['(none) skip=contains-variable', '(none) skip=invalid-value'];
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(name, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  else ok(name);
}
{
  checks++;
  const name = 'unsupported: a stage-scoped ARG is still tracked by Renovate (Docker refuses to build it; nothing warns)';
  const got = (await extract('arg-from-stage-scoped.Dockerfile.txt')).map(short);
  const want = [`alpine:3.23.2@3333…`, `node:26.12.1-alpine@1111…`];
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(name, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)} — if Renovate now rejects this shape, update README`);
  else ok(name);
}
{
  checks++;
  const name = 'unsupported: a version spliced into a tag is extracted, but auto-replace changes nothing';
  const deps = await extract('arg-from-split-tag.Dockerfile.txt');
  const wrong = [];
  if (deps.length !== 1 || deps[0].depName !== 'node' || deps[0].currentValue !== '26.12.1-alpine') wrong.push(`extracted ${JSON.stringify(deps.map(short))}`);
  else {
    try {
      const { content, current } = await applyInTurn('arg-from-split-tag.Dockerfile.txt', [0], { newValue: '26.13.1-alpine', updateType: 'minor' });
      const changed = changedLines(content, current);
      if (changed.length) wrong.push(`auto-replace now rewrites it — update README:\n${changed.map(([b, a]) => `- ${b}\n+ ${a}`).join('\n')}`);
    } catch (err) {
      wrong.push(`auto-replace threw ${err.message} (does the fixture quote the substituted reference somewhere?)`);
    }
  }
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}
{
  // Not ARG-specific: the docker versioning rule every image above runs under.
  // A tag carrying a second version (`-alpine3.22`, `-noble`) keeps that
  // suffix forever; Renovate moves only the first version.
  checks++;
  const name = 'dual-version tags: docker versioning never moves the OS suffix';
  const wrong = [
    ['18.4-alpine3.22', '18.1-alpine3.22', true],
    ['18.7-alpine3.24', '18.1-alpine3.22', false],
    ['8.12.0-alpine3.23', '8.2.3-alpine3.22', false],
    ['12.3.3-noble', '12.0.2-noble', true],
    ['12.3.3-resolute', '12.0.2-noble', false],
    ['26.13.1-alpine', '26.12.1-alpine', true],
  ]
    .filter(([v, cur, want]) => dockerVersioning.isCompatible(v, cur) !== want)
    .map(([v, cur, want]) => `isCompatible(${v}, ${cur}) is ${!want}, expected ${want}`);
  if (wrong.length) fail(name, wrong.join('\n') + '\nIf Renovate now moves the suffix, update README.');
  else ok(name);
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n`);
  for (const f of failures) console.error(`  FAIL ${f}\n`);
  console.error(
    'These are BEHAVIOR failures. `renovate-config-validator` will still pass on\n' +
      'this config. If the change was deliberate, update the expectation and say\n' +
      'why in the commit message.\n',
  );
  process.exit(1);
}
console.log(`\n${checks} checks passed against Renovate at ${DIST}`);
