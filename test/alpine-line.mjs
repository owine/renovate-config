#!/usr/bin/env node
// Behavior tests for alpine.json's `alpine line`: the customManager that gives
// every digest-pinned `image:X.Y[.Z]-alpineA.B@sha256:…` tag a second dep
// owning its Alpine suffix, and the rules that version, group and gate it.
//
// WHY THIS EXISTS: docker versioning's compatibility key is the tag suffix, so
// the dockerfile manager moves `node:26.13.1-alpine3.24`'s node version and
// NEVER its `-alpine3.24`; the image silently stops updating once upstream
// leaves that line (house-manager pins node and postgres this way). The fix
// only works while several silent things hold, none of which
// `renovate-config-validator --strict` can see:
//   - the line dep's value is the WHOLE tag, so the digest lookup resolves a
//     real tag (on the bare `3.25` Renovate fetched `node:3.25` and dropped the
//     update with 'Could not determine new digest');
//   - config:best-practices' built-in workarounds:nodeDockerVersioning splits
//     the suffix off node's value before versioning runs, re-freezing the line
//     for node only, unless the rule passes the whole tag through;
//   - node's line dep keeps the node version (a version change must ride
//     toolchain-versions with .nvmrc/engines), while every other image may move
//     diagonally (redis 8.4.x exists only on alpine3.22, 8.6+ only on 3.23);
//   - same-line, digest and pinDigest steps stay with the native dep;
//   - the runtime `alpine:` base and every suffixed image cross on ONE branch,
//     and the soak cannot drop a member from it.
//
// Same engine as the other tests: the real regex and dockerfile extractors,
// built-in presets, package-rule engine, versioning, lookup filters, bucket
// and internal-check filters, branch builder and auto-replacer out of the
// Renovate dist the validate workflow's container ships.
//
// Locally:  npm i renovate && RENOVATE_DIST=./node_modules/renovate/dist node test/alpine-line.mjs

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

const { extractPackageFile: extractRegex } = await load('modules/manager/custom/regex/index.js');
const { extractPackageFile: extractDockerfile } = await load('modules/manager/dockerfile/extract.js');
const { defaultConfig: dockerfileDefaults } = await load('modules/manager/dockerfile/index.js');
const { normalizeDepNames } = await load('workers/repository/extract/manager-files.js');
const { resolveConfigPresets } = await load('config/presets/index.js');
const { applyPackageRules } = await load('util/package-rules/index.js');
const { get: getVersioning } = await load('modules/versioning/index.js');
const { matchVersionCompatibility } = await load('workers/repository/process/lookup/version-compatibility.js');
const { filterVersions } = await load('workers/repository/process/lookup/filter.js');
const { groupReleasesIntoBuckets } = await load('workers/repository/process/lookup/bucket.js');
const { filterInternalChecks } = await load('workers/repository/process/lookup/filter-checks.js');
const { classifyRelease } = await load('workers/repository/process/lookup/update-type.js');
const { generateBranchConfig } = await load('workers/repository/updates/generate.js');
const { getConfig: getDefaults } = await load('config/defaults.js');
const { parseSingleYaml } = await load('util/yaml.js');
const { checkMinimumReleaseAge } = await load('util/minimum-release-age.js');
const { doAutoReplace } = await load('workers/repository/update/branch/auto-replace.js');
const { matchRegexOrGlobList } = await load('util/string-match.js');
const { GlobalConfig } = await load('config/global.js');
const { init } = await load('logger/index.js');
await init();

const workspace = mkdtempSync(join(tmpdir(), 'renovate-alpine-line-'));
GlobalConfig.set({ localDir: workspace });
process.on('exit', () => rmSync(workspace, { recursive: true, force: true }));

const preset = (f) => JSON.parse(readFileSync(join(HERE, '..', f), 'utf8'));
const def = preset('default.json');
const FIXTURE = 'alpine-line.Dockerfile.txt';
const content = readFileSync(join(HERE, 'fixtures', FIXTURE), 'utf8');

const failures = [];
const fail = (name, msg) => failures.push(`${name}\n    ${msg.replace(/\n/g, '\n    ')}`);
let checks = 0;
const ok = (name) => console.log(`  ok  ${name}`);
const bindFail = (msg) => {
  console.error(`\n${msg}\n`);
  for (const f of failures) console.error(`  FAIL ${f}\n`);
  process.exit(2);
};

// ---------------------------------------------------------------------------
// Binding: the manager, and the built-in rules it has to override
// ---------------------------------------------------------------------------
const cm = (preset('alpine.json').customManagers ?? []).find((m) => m.depTypeTemplate === 'alpine-line');
if (!cm) bindFail("alpine.json has no customManager with depTypeTemplate 'alpine-line'; the checks below cannot bind.");

// Built-in rules first (config:best-practices pulls in
// workarounds:nodeDockerVersioning, the versionCompatibility this has to
// override). Same resolution as commit-types.mjs: an empty result is a
// binding failure, never a pass.
const resolved = await resolveConfigPresets({ extends: def.extends });
const builtin = resolved?.config?.packageRules ?? [];
if (!builtin.length) bindFail(`Resolved default.json's extends but got no built-in packageRules; resolveConfigPresets changed its return shape.`);

// Each :alpine consumer's real extends order. :alpine is last in all but
// claude-terminal-home-assistant, which extends :node after it.
const consumers = {
  'node + alpine (doc-scanner, house-manager)': ['automerge.json', 'node.json', 'docker.json', 'alpine.json'],
  labelprint: ['automerge.json', 'go.json', 'docker.json', 'alpine.json'],
  'nut-cgi': ['automerge.json', 'docker.json', 'alpine.json'],
  'claude-terminal-home-assistant': ['automerge.json', 'python.json', 'docker.json', 'alpine.json', 'node.json', 'home-assistant.json'],
};
// Images named by a preset extended AFTER :alpine in that chain. matchPackageNames
// matches packageName, which a line dep shares with its image, so such a preset
// wins the group; README says to extend :alpine last.
const namedAfterAlpine = (files) => {
  const after = files.slice(files.indexOf('alpine.json') + 1);
  return (img) => after.some((f) => (preset(f).packageRules ?? []).some((r) => (r.matchPackageNames ?? []).includes(img)));
};
const consumerConfig = (files, local = []) => ({
  internalChecksFilter: 'strict', // Renovate's global default
  rangeStrategy: def.rangeStrategy,
  separateMajorMinor: def.separateMajorMinor,
  separateMultipleMajor: def.separateMultipleMajor,
  minimumReleaseAge: def.minimumReleaseAge,
  minimumReleaseAgeBehaviour: def.minimumReleaseAgeBehaviour,
  packageRules: [...builtin, ...def.packageRules, ...files.flatMap((f) => preset(f).packageRules ?? []), ...local],
});
const mainChain = consumerConfig(consumers['node + alpine (doc-scanner, house-manager)']);

// ---------------------------------------------------------------------------
// The manager's shape
// ---------------------------------------------------------------------------
{
  checks++;
  const name = 'manager: file patterns mirror the built-in dockerfile manager exactly';
  if (JSON.stringify(cm.managerFilePatterns) !== JSON.stringify(dockerfileDefaults.managerFilePatterns))
    fail(name, `alpine.json ${JSON.stringify(cm.managerFilePatterns)}\nbuilt-in    ${JSON.stringify(dockerfileDefaults.managerFilePatterns)}\nA Dockerfile the native manager reads would get no line dep (or the reverse).`);
  else ok(name);
}
{
  checks++;
  const name = 'manager: anchored to line start, `[ \\t]` separators, no inline flags';
  const wrong = [];
  for (const s of cm.matchStrings) {
    if (!s.startsWith('(?:^|\\n)[ \\t]*')) wrong.push(`not anchored with (?:^|\\n)[ \\t]*: ${s.slice(0, 40)}…`);
    if (s.includes('\\s')) wrong.push('uses \\s (matches newlines; PR #4)');
    if (/\(\?[a-z]+\)/.test(s)) wrong.push('uses an inline flag (breaks under the native-RegExp fallback)');
  }
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}
{
  checks++;
  const name = `manager: the fixture is never live to this repo's own Renovate`;
  const patterns = [
    dockerfileDefaults.managerFilePatterns,
    ...readdirSync(join(HERE, '..')).filter((f) => f.endsWith('.json')).flatMap((f) => (preset(f).customManagers ?? []).map((m) => m.managerFilePatterns)),
  ];
  if (patterns.some((p) => matchRegexOrGlobList(`test/fixtures/${FIXTURE}`, p))) fail(name, `a Dockerfile pattern matches test/fixtures/${FIXTURE}`);
  else ok(name);
}

// ---------------------------------------------------------------------------
// Extraction: one line dep per digest-pinned suffixed tag, whole tag as value
// ---------------------------------------------------------------------------
const D = (c) => `sha256:${c.repeat(64)}`;
const DAY = 86_400_000;
const lineDeps = (extractRegex(content, 'Dockerfile', cm)?.deps ?? []).map((d) => {
  normalizeDepNames(d);
  return { ...d, manager: 'regex', packageFile: 'Dockerfile' };
});
const WANT = [
  ['node', '26.12.1-alpine3.23', D('1')],
  ['node', '26.13.1-alpine3.24', D('2')],
  ['golang', '1.27.4-alpine3.24', D('3')],
  ['postgres', '19.0-alpine3.24', D('4')],
  ['docker.io/library/redis', '8.4.8-alpine3.22', D('5')],
];
{
  checks++;
  const name = 'extraction: exactly the digest-pinned -alpineA.B tags, as whole-tag docker deps';
  const got = lineDeps.map((d) => [d.packageName, d.currentValue, d.currentDigest]);
  const wrong = [];
  if (JSON.stringify(got) !== JSON.stringify(WANT)) wrong.push(`got\n  ${got.map((g) => g.join(' ')).join('\n  ')}\nwant\n  ${WANT.map((g) => g.join(' ')).join('\n  ')}`);
  for (const d of lineDeps) {
    if (d.datasource !== 'docker' || d.depType !== 'alpine-line' || d.depName !== `${d.packageName} (alpine line)`)
      wrong.push(`${d.packageName}: datasource ${d.datasource}, depType ${d.depType}, depName ${d.depName}`);
  }
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(`${name} (${lineDeps.length})`);
}
// A wrong extraction is OUR regex regressing (exit 1), not the dist moving.
if (lineDeps.length !== WANT.length || lineDeps.some((d, i) => d.currentValue !== WANT[i][1])) {
  console.error(`\nextraction returned ${lineDeps.length} line deps, expected ${WANT.length}; the checks below cannot run.\n`);
  for (const f of failures) console.error(`  FAIL ${f}\n`);
  process.exit(1);
}
const line = (img, value) => lineDeps.find((d) => d.packageName === img && (!value || d.currentValue === value));

{
  // The native dockerfile dep must still exist beside each line dep, on the
  // same tag and digest: the two deps split the tag's two axes between them.
  checks++;
  const name = 'coexistence: each line dep sits beside a native dockerfile dep on the same tag and digest';
  const native = (await extractDockerfile(content, 'Dockerfile', {}))?.deps ?? [];
  const missing = lineDeps.filter((l) => !native.some((n) => n.packageName === l.packageName && n.currentValue === l.currentValue && n.currentDigest === l.currentDigest));
  if (missing.length) fail(name, `no native dep for ${missing.map((m) => `${m.packageName}:${m.currentValue}`).join(', ')}`);
  else ok(name);
}

// ---------------------------------------------------------------------------
// Rules, through each consumer chain
// ---------------------------------------------------------------------------
const APP_MAJOR = preset('alpine.json').customManagers[0].versioningTemplate;
const nodeDep = line('node', '26.13.1-alpine3.24');
const nativeImage = (packageName, currentValue) => ({ manager: 'dockerfile', depName: packageName, packageName, datasource: 'docker', currentValue, packageFile: 'Dockerfile' });

for (const [repo, files] of Object.entries(consumers)) {
  checks++;
  const name = `rules: line deps group, gate, versioning and soak filter (${repo})`;
  const cfg = consumerConfig(files);
  const skip = namedAfterAlpine(files);
  const wrong = [];
  for (const d of lineDeps.filter((x) => !skip(x.packageName)).filter((x, i, a) => a.findIndex((y) => y.packageName === x.packageName) === i)) {
    const label = d.packageName;
    const minor = await applyPackageRules({ ...cfg, ...d, updateType: 'minor' });
    if (minor.enabled === false) wrong.push(`${label} minor: disabled`);
    if (minor.groupName !== 'alpine line') wrong.push(`${label} minor: groupName ${JSON.stringify(minor.groupName)}`);
    if (minor.automerge !== false) wrong.push(`${label} minor: automerge ${minor.automerge}`);
    if (!minor.addLabels?.includes('needs-review')) wrong.push(`${label} minor: addLabels ${JSON.stringify(minor.addLabels)}`);
    if (minor.internalChecksFilter !== 'none') wrong.push(`${label}: internalChecksFilter ${minor.internalChecksFilter}`);
    if (minor.semanticCommitType !== 'deps') wrong.push(`${label}: typed ${minor.semanticCommitType}:`);
    if (minor.versionCompatibility !== '^(?<version>.+)$') wrong.push(`${label}: versionCompatibility ${JSON.stringify(minor.versionCompatibility)} (would split the suffix off)`);
    const wantV = label === 'node' ? 'exact node version' : 'app major';
    const isNodeExact = /\(\?<compatibility>\\d\+\\\.\\d\+\\\.\\d\+\)/.test(minor.versioning ?? '');
    if (label === 'node' ? !isNodeExact : minor.versioning !== APP_MAJOR) wrong.push(`${label}: versioning ${minor.versioning}, expected the ${wantV} key`);
    for (const updateType of ['patch', 'digest', 'pinDigest']) {
      const res = await applyPackageRules({ ...cfg, ...d, updateType });
      if (res.enabled !== false) wrong.push(`${label} ${updateType}: enabled (the native dep owns it)`);
    }
  }
  // The runtime base's line move joins the same branch, unsoaked (review is
  // its gate); its patch does not, and keeps the soak.
  const soakDays = (c) => checkMinimumReleaseAge(c, new Date().toISOString()).minimumReleaseAgeMs / DAY;
  const baseMinor = await applyPackageRules({ ...cfg, ...nativeImage('alpine', '3.23.8'), updateType: 'minor' });
  const basePatch = await applyPackageRules({ ...cfg, ...nativeImage('alpine', '3.24.3'), updateType: 'patch' });
  if (baseMinor.groupName !== 'alpine line' || baseMinor.automerge !== false || soakDays(baseMinor) !== 0)
    wrong.push(`alpine:X.Y minor: groupName ${JSON.stringify(baseMinor.groupName)}, automerge ${baseMinor.automerge}, soak ${soakDays(baseMinor)} days (want 0)`);
  if (basePatch.groupName !== 'dockerfile bases' || basePatch.automerge !== true || soakDays(basePatch) !== 3)
    wrong.push(`alpine:X.Y.Z patch: groupName ${JSON.stringify(basePatch.groupName)}, automerge ${basePatch.automerge}, soak ${soakDays(basePatch)} days (want 3)`);
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}
{
  checks++;
  const name = 'rules: native dockerfile deps are untouched (node keeps toolchain-versions + LTS versioning, postgres keeps dockerfile bases)';
  const wrong = [];
  const n = await applyPackageRules({ ...mainChain, ...nativeImage('node', '26.13.1-alpine3.24'), updateType: 'minor' });
  if (n.groupName !== 'toolchain-versions' || n.versioning !== 'node') wrong.push(`native node: groupName ${JSON.stringify(n.groupName)}, versioning ${n.versioning}`);
  const p = await applyPackageRules({ ...mainChain, ...nativeImage('postgres', '19.0-alpine3.24'), updateType: 'minor' });
  if (p.groupName !== 'dockerfile bases') wrong.push(`native postgres: groupName ${JSON.stringify(p.groupName)}`);
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}
{
  // Not a preset assertion: proof the trap the versionCompatibility override
  // exists for is still real. If the built-in stops splitting node's suffix,
  // this fails and the rule's description needs revisiting.
  checks++;
  const name = "built-in: workarounds:nodeDockerVersioning still splits docker node's suffix off (why the line rule passes the whole tag through)";
  const n = await applyPackageRules({ ...mainChain, ...nativeImage('node', '26.13.1-alpine3.24') });
  const split = matchVersionCompatibility({ ...n, currentValue: '26.13.1-alpine3.24' });
  if (split?.currentCompatibility !== '-alpine3.24') fail(name, `versionCompatibility ${JSON.stringify(n.versionCompatibility)} now yields ${JSON.stringify(split)}`);
  else ok(name);
}
{
  // A consumer's own packageRules run after every preset. house-manager grouped
  // `postgres` by name (until #776 dropped its postgres stage), which also
  // captured the postgres line dep: the README
  // tells such a consumer to re-assert the group last. Measured on the real
  // house-manager config: without it the postgres line move opened on
  // renovate/postgres, apart from node's and the runtime base's.
  checks++;
  const name = "consumer: a local name-keyed group captures a line dep; a final `matchDepTypes: [alpine-line]` rule restores it";
  const files = consumers['node + alpine (doc-scanner, house-manager)'];
  const localGroup = { matchDatasources: ['docker'], matchPackageNames: ['pgvector/pgvector', 'postgres'], groupName: 'postgres' };
  const reassert = { matchDepTypes: ['alpine-line'], groupName: 'alpine line' };
  const pg = line('postgres');
  const without = await applyPackageRules({ ...consumerConfig(files, [localGroup]), ...pg, updateType: 'minor' });
  const withIt = await applyPackageRules({ ...consumerConfig(files, [localGroup, reassert]), ...pg, updateType: 'minor' });
  const nativeWith = await applyPackageRules({ ...consumerConfig(files, [localGroup, reassert]), ...nativeImage('postgres', '19.0-alpine3.24'), updateType: 'minor' });
  const wrong = [];
  if (without.groupName !== 'postgres') wrong.push(`without the re-assertion: groupName ${JSON.stringify(without.groupName)} (expected the local group to win; README's advice may be stale)`);
  if (withIt.groupName !== 'alpine line') wrong.push(`with it: groupName ${JSON.stringify(withIt.groupName)}`);
  if (nativeWith.groupName !== 'postgres') wrong.push(`the re-assertion leaked onto the native postgres dep: ${JSON.stringify(nativeWith.groupName)}`);
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}

// ---------------------------------------------------------------------------
// Lookup: which tag each line dep proposes
//
// Renovate's own lookup steps in its order: versionCompatibility split,
// filterVersions, the isCompatible filter, buckets, the internal-check filter,
// then classifyRelease. Tags are real Docker Hub tags recorded 2026-11-30;
// `*` marks a synthetic future tag.
// ---------------------------------------------------------------------------
const proposals =async (cfg, dep, tags, ages = {}) => {
  const c = await applyPackageRules({ ...cfg, ...dep });
  const versioning = getVersioning(c.versioning);
  const compareValue = matchVersionCompatibility(c)?.compareValue ?? c.currentValue;
  const releases = tags.map((t) => t.replace(/^\*/, '')).map((version) => ({ version, releaseTimestamp: new Date(Date.now() - (ages[version] ?? 30) * DAY).toISOString() }));
  const usable = filterVersions(c, compareValue, null, releases.filter((r) => versioning.isVersion(r.version)), versioning).filter((r) => versioning.isCompatible(r.version, compareValue));
  const out = [];
  for (const [bucket, rs] of Object.entries(groupReleasesIntoBuckets(c, compareValue, usable, versioning))) {
    const sorted = rs.sort((a, b) => versioning.sortVersions(a.version, b.version));
    const { release } = await filterInternalChecks(c, versioning, bucket, sorted);
    if (!release) continue;
    const updateType = classifyRelease(versioning, compareValue, release.version);
    const typed = await applyPackageRules({ ...cfg, ...dep, updateType });
    out.push({ newValue: release.version, updateType, enabled: typed.enabled !== false, groupName: typed.groupName, releaseTimestamp: release.releaseTimestamp, cfg: typed });
  }
  return out;
};
const TAGS = {
  node: ['26.12.1-alpine3.22', '26.12.1-alpine3.23', '26.12.1-alpine3.24', '26.13.1-alpine3.23', '26.13.1-alpine3.24', '26.13.1-alpine', '26.13.1-trixie', '*27.0.0-alpine3.24'],
  postgres: ['18.1-alpine3.22', '18.1-alpine3.23', '18.4-alpine3.22', '18.4-alpine3.23', '18.4-alpine3.24', '18.7-alpine3.23', '18.7-alpine3.24', '18.7-alpine', '18.7-trixie', '19.0-alpine3.23', '19.0-alpine3.24'],
  redis: ['8.2.3-alpine3.22', '8.4.8-alpine3.22', '8.6.8-alpine3.23', '8.12.0-alpine3.23', '8.12.0-alpine', '8.12.0-trixie', '*9.0.0-alpine3.24'],
};
const lookupCases = [
  { dep: { ...line('node'), currentValue: '26.12.1-alpine3.23' }, tags: TAGS.node, want: ['26.12.1-alpine3.24 minor'], why: 'node moves the line at its version, never to 26.13.1 (toolchain-versions owns that) or 27' },
  { dep: nodeDep, tags: TAGS.node, want: [], why: 'node already on the newest line for its version: nothing' },
  { dep: { ...line('postgres'), currentValue: '18.1-alpine3.22' }, tags: TAGS.postgres, want: ['18.7-alpine3.24 minor'], why: 'postgres moves diagonally to the newest line within its major, never to 19' },
  { dep: { ...line('docker.io/library/redis'), packageName: 'redis', currentValue: '8.4.8-alpine3.22' }, tags: TAGS.redis, want: ['8.12.0-alpine3.23 minor'], why: 'redis escapes the deadlock: 8.4.x is only on 3.22, so only a diagonal move exists' },
  { dep: line('postgres'), tags: TAGS.postgres, want: [], why: 'postgres on the newest line and version: nothing' },
  { dep: { ...line('postgres'), currentValue: '18.4-alpine3.24' }, tags: TAGS.postgres, want: ['18.7-alpine3.24 patch (disabled)'], why: 'a same-line step is a patch, left to the native dep' },
];
for (const c of lookupCases) {
  checks++;
  const name = `lookup: ${c.dep.packageName} ${c.dep.currentValue} — ${c.why}`;
  const got = (await proposals(mainChain, c.dep, c.tags)).map((p) => `${p.newValue} ${p.updateType}${p.enabled ? '' : ' (disabled)'}`);
  if (JSON.stringify(got) !== JSON.stringify(c.want)) fail(name, `got ${JSON.stringify(got)}, want ${JSON.stringify(c.want)}`);
  else ok(`${name}${got.length ? ` (-> ${got.join(', ')})` : ''}`);
}

// ---------------------------------------------------------------------------
// The soak must not open the PR half-moved
//
// A three-member crossing (house-manager's shape before #776 dropped its
// postgres stage): the runtime alpine base, node and postgres, each dated by
// its own image. Under the default strict filter whichever is still
// soaking drops off the branch, and the PR then fails the consumer's line
// tripwire. All three must stay. No member is soaked (the PR's review gates
// it; the consumer's hand-edit commit never carried stability-days anyway, so
// a soak only ever showed on Renovate's own commit): stability-days is green
// whatever the tags' ages.
//
// The lookup filter runs on the config BEFORE update-type rules apply:
// filterInternalChecks reads `internalChecksFilter` from it and resolves only
// `minimumReleaseAge` per update type. So an `internalChecksFilter` on a
// `matchUpdateTypes` rule is inert. The alpine minor rule carried one in #187
// and Alpine 3.25.0 then sat in Pending Status Checks, off the branch.
// ---------------------------------------------------------------------------
const branchMembers = async (ages) => {
  const docker = getVersioning('docker');
  const members = [];
  const baseLookup = await applyPackageRules({ ...mainChain, ...nativeImage('alpine', '3.23.8') });
  const baseRel = [{ version: '3.24.4', releaseTimestamp: new Date(Date.now() - ages.alpine * DAY).toISOString() }];
  const b = await filterInternalChecks({ ...baseLookup, currentVersion: '3.23.8' }, docker, 'non-major', baseRel);
  const base = await applyPackageRules({ ...mainChain, ...nativeImage('alpine', '3.23.8'), updateType: 'minor' });
  members.push({ ...base, packageFile: 'Dockerfile (runtime)', newVersion: b.release.version, releaseTimestamp: b.release.releaseTimestamp, pendingChecks: b.pendingChecks, branchName: 'renovate/alpine-line' });
  for (const [dep, tags, file] of [
    [{ ...line('node'), currentValue: '26.13.1-alpine3.23' }, ['26.13.1-alpine3.24'], 'Dockerfile (base)'],
    [{ ...line('postgres'), currentValue: '19.0-alpine3.23' }, ['19.0-alpine3.24'], 'Dockerfile (pgclient)'],
  ]) {
    const [p] = await proposals(mainChain, dep, tags, { [tags[0]]: ages[dep.packageName] });
    if (!p) return null;
    members.push({ ...p.cfg, packageFile: file, newVersion: p.newValue, releaseTimestamp: p.releaseTimestamp, branchName: 'renovate/alpine-line' });
  }
  return members;
};
for (const t of [
  { why: 'every image soaked', ages: { alpine: 10, node: 10, postgres: 10 }, stability: 'green' },
  { why: 'alpine soaked, node -alpine3.24 tag fresh', ages: { alpine: 10, node: 1, postgres: 10 }, stability: 'green' },
  { why: 'alpine:X.Y fresh, line tags soaked (Alpine 3.25.0, 2026-12-04)', ages: { alpine: 1, node: 10, postgres: 10 }, stability: 'green' },
  { why: 'every image fresh', ages: { alpine: 1, node: 1, postgres: 1 }, stability: 'green' },
]) {
  checks++;
  const name = `soak: one branch carries the whole crossing — ${t.why}`;
  const members = await branchMembers(t.ages);
  if (!members) {
    fail(name, 'a member proposed nothing at all');
    continue;
  }
  const branch = generateBranchConfig(members.map((m) => ({ ...m })));
  const wrong = [];
  const kept = branch.upgrades.map((u) => u.packageFile).sort();
  if (kept.length !== 3) wrong.push(`branch kept only ${JSON.stringify(kept)}; the rest were dropped as pending`);
  const lines = new Set(branch.upgrades.map((u) => u.newVersion.match(/(\d+\.\d+)(?:\.\d+)?$/)?.[1] ?? u.newVersion));
  if (lines.size !== 1) wrong.push(`members target different lines: ${JSON.stringify([...lines])}`);
  if (branch.automerge !== false) wrong.push(`branch automerge ${branch.automerge}`);
  const stability = branch.upgrades.some((u) => checkMinimumReleaseAge(u, u.releaseTimestamp).isPending) ? 'yellow' : 'green';
  if (stability !== t.stability) wrong.push(`renovate/stability-days would be ${stability}, expected ${t.stability}`);
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(`${name} (-> 3.24, stability-days ${stability})`);
}

// ---------------------------------------------------------------------------
// Title: `deps: update alpine line to vX.Y`, the target line
//
// Consumers squash-merge, so the title is the commit subject and the
// release-drafter line (`update <group> to <to>`). Members are laid over
// Renovate's defaults (commitMessage templates, `group.commitMessageTopic`)
// with semantic commits on, as consumers have them, and carry newMajor/newMinor
// the way lookup sets them (versioning.getMajor/getMinor of newVersion).
// ---------------------------------------------------------------------------
{
  const titled = (members) =>
    members.map((m) => {
      const v = getVersioning(m.versioning);
      return { ...getDefaults(), ...m, semanticCommits: 'enabled', semanticCommitScope: def.semanticCommitScope, newValue: m.newVersion, newMajor: v.getMajor(m.newVersion), newMinor: v.getMinor(m.newVersion) };
    });
  // release-drafter-v8.yml's first group-changes rule: `deps: update <group> to <to>`.
  const rule = parseSingleYaml(readFileSync(join(HERE, '..', 'release-drafter-v8.yml'), 'utf8'))?.['group-changes']?.[0]?.pattern ?? '';
  const drafterVersioned = new RegExp(rule.replace(/^\/|\/$/g, ''));
  if (!drafterVersioned.source.includes('(?<to>')) bindFail(`release-drafter-v8.yml group-changes[0] has no (?<to>) group (got ${JSON.stringify(rule)}); the title checks cannot bind.`);
  const all = await branchMembers({ alpine: 10, node: 10, postgres: 10 });
  const [base, node, pg] = all ?? [];
  // The same crossing aimed one line further, so a title hard-coded to the
  // fixture's line can't pass.
  const to325 = all && [{ ...base, newVersion: '3.25.0' }, { ...node, newVersion: '26.13.1-alpine3.25' }, { ...pg, newVersion: '19.0-alpine3.25' }];
  const cases = [
    { why: 'the whole crossing', members: all, want: 'deps: update alpine line to v3.24' },
    { why: 'the whole crossing, one line further', members: to325, want: 'deps: update alpine line to v3.25' },
    { why: 'a line dep alone (no alpine: runtime stage)', members: [node], want: 'deps: update alpine line to v3.24' },
    { why: 'the alpine:X.Y minor alone (it publishes first)', members: [base], want: 'deps: update alpine line to v3.24' },
    { why: 'half-moved: alpine + node line only', members: [base, node], want: 'deps: update alpine line to v3.24' },
    { why: 'members aiming at different lines', members: [base, { ...node, newVersion: '26.13.1-alpine3.25' }], want: 'deps: update alpine line' },
  ];
  for (const c of cases) {
    checks++;
    const name = `title: ${c.why} -> "${c.want}"`;
    if (!all) {
      fail(name, 'a member proposed nothing at all');
      continue;
    }
    const branch = generateBranchConfig(titled(c.members));
    const drafter = drafterVersioned.exec(branch.prTitle);
    const wrong = [];
    if (branch.prTitle !== c.want) wrong.push(`prTitle ${JSON.stringify(branch.prTitle)}`);
    if (branch.commitMessage?.split('\n')[0] !== c.want) wrong.push(`commit subject ${JSON.stringify(branch.commitMessage)}`);
    if (c.want.includes(' to ') && (drafter?.groups.group !== 'alpine line' || drafter?.groups.to !== c.want.split(' to ')[1]))
      wrong.push(`release-drafter group-changes rule 1 reads ${JSON.stringify(drafter?.groups)}`);
    if (wrong.length) fail(name, wrong.join('\n'));
    else ok(name);
  }
}

// ---------------------------------------------------------------------------
// Auto-replace: the line move rewrites tag and digest on one line only
// ---------------------------------------------------------------------------
const NEW = D('f');
writeFileSync(join(workspace, 'Dockerfile'), content);
const replaceCases = [
  [line('node', '26.12.1-alpine3.23'), '26.12.1-alpine3.24', 'the global ARG form'],
  [line('node', '26.13.1-alpine3.24'), '26.13.1-alpine3.25', 'a plain FROM'],
  [line('golang'), '1.27.4-alpine3.25', 'a FROM with --platform'],
  [line('postgres'), '19.1-alpine3.25', 'a diagonal move'],
  [line('docker.io/library/redis'), '8.12.0-alpine3.23', 'the fully qualified spelling'],
];
for (const [dep, newValue, why] of replaceCases) {
  checks++;
  const name = `auto-replace: ${dep.packageName} ${dep.currentValue} -> ${newValue} (${why}) rewrites one line`;
  try {
    const depIndex = lineDeps.indexOf(dep);
    const upgrade = { ...cm, ...dep, manager: 'regex', packageFile: 'Dockerfile', depIndex, baseDeps: lineDeps, newValue, newDigest: NEW, updateType: 'minor' };
    const after = await doAutoReplace(upgrade, content, false, true);
    const [b, a] = [content.split('\n'), after.split('\n')];
    const changed = Array.from({ length: Math.max(b.length, a.length) }, (_, i) => [b[i], a[i]]).filter(([x, y]) => x !== y);
    const from = `${dep.currentValue}@${dep.currentDigest}`;
    if (changed.length !== 1) fail(name, `changed ${changed.length} line(s)\n${changed.map(([x, y]) => `- ${x}\n+ ${y}`).join('\n')}`);
    else if (!changed[0][0].includes(from) || changed[0][1] !== changed[0][0].replace(from, `${newValue}@${NEW}`))
      fail(name, `rewrote the wrong text\n- ${changed[0][0]}\n+ ${changed[0][1]}`);
    else ok(name);
  } catch (err) {
    fail(name, `auto-replace threw: ${err.message}`);
  }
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
