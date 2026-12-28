#!/usr/bin/env node
// Behavior tests for WHO merges the groups that open before the soak ends.
//
// WHY THIS EXISTS: three groups (`toolchain-versions`, `python runtime`, `go
// toolchain`) set `internalChecksFilter: none`, so the soak cannot split them
// (#132). Their PR then opens before every member has aged, and only the
// `renovate/stability-days` status holds the merge. Two gaps sat behind that,
// both from GitHub-native auto-merge (`platformAutomerge`, on by default):
//   - GitHub merges once the REQUIRED checks pass, and no consumer requires
//     `renovate/stability-days`. trip-tracker #343 (Python 3.15.2, released
//     2026-10-25) merged 2026-10-27 with the status still pending.
//   - Renovate arms it when the PR opens and never disarms it. doc-scanner
//     #418 opened automergeable (.nvmrc + pnpm); the node image joined a day
//     later, flipping it to `needs-review`, and GitHub merged it 2 minutes on.
// So each such group also sets `platformAutomerge: false`: Renovate merges it
// itself, re-deciding `automerge` and reading the status on every run. Every
// other group keeps GitHub's instant merge.
//
// It also guards a trap: filterInternalChecks reads `internalChecksFilter`
// from the dep's config BEFORE update-type rules apply, so on a
// `matchUpdateTypes` rule it does nothing (alpine.json's base minor, #187).
//
// Same approach as custom-managers.mjs: the real package-rule engine, lookup
// filter, branch builder and PR-options builder out of the Renovate dist the
// validate workflow's container already ships, starting from Renovate's own
// option defaults so `platformAutomerge` is really on unless a rule says not.
//
// Locally:  npm i renovate && RENOVATE_DIST=./node_modules/renovate/dist node test/merge-gates.mjs

import { readFileSync, readdirSync } from 'node:fs';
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

const { getConfig: getDefaults } = await load('config/defaults.js');
const { resolveConfigPresets } = await load('config/presets/index.js');
const { applyPackageRules } = await load('util/package-rules/index.js');
const { get: getVersioning } = await load('modules/versioning/index.js');
const { filterInternalChecks } = await load('workers/repository/process/lookup/filter-checks.js');
const { classifyRelease } = await load('workers/repository/process/lookup/update-type.js');
const { generateBranchConfig } = await load('workers/repository/updates/generate.js');
const { checkMinimumReleaseAge } = await load('util/minimum-release-age.js');
const { getPlatformPrOptions } = await load('workers/repository/update/pr/index.js');
const { shouldReuseExistingBranch } = await load('workers/repository/update/branch/reuse.js');
const { setPlatformApi } = await load('modules/platform/index.js');
const { LocalFs } = await load('modules/platform/local/scm.js');
const { init } = await load('logger/index.js');
await init();

const ROOT = join(HERE, '..');
const preset = (f) => JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
const def = preset('default.json');

const failures = [];
const fail = (name, msg) => failures.push(`${name}\n    ${msg.replace(/\n/g, '\n    ')}`);
let checks = 0;
const ok = (name) => console.log(`  ok  ${name}`);
const bindFail = (msg) => {
  console.error(`\n${msg}\n`);
  process.exit(2);
};

const defaults = getDefaults();
if (defaults.platformAutomerge !== true || defaults.internalChecksFilter !== 'strict' || defaults.automergeType !== 'pr')
  bindFail(
    `Renovate's defaults changed: platformAutomerge ${defaults.platformAutomerge}, internalChecksFilter ${defaults.internalChecksFilter}, automergeType ${defaults.automergeType}.\n` +
      'Every check below assumes GitHub-native auto-merge is on and the soak filter strict unless a rule says otherwise.',
  );
const resolved = await resolveConfigPresets({ extends: def.extends });
const builtin = resolved?.config?.packageRules ?? [];
if (!builtin.length) bindFail(`Resolved default.json's extends but got no built-in packageRules; resolveConfigPresets changed its return shape.`);

// A consumer chain on Renovate's defaults: built-ins, default.json, then each
// preset in the consumer's own extends order.
const { extends: _x, packageRules: defRules, description: _d, ...defTop } = def;
const consumerConfig = (files) => ({
  ...defaults,
  ...defTop,
  packageRules: [...builtin, ...defRules, ...files.flatMap((f) => preset(f).packageRules ?? [])],
});

// ---------------------------------------------------------------------------
// Invariants over every preset rule
// ---------------------------------------------------------------------------
const presetFiles = readdirSync(ROOT).filter((f) => f.endsWith('.json') && !['renovate.json', 'package.json'].includes(f));
const rules = presetFiles.flatMap((f) => (preset(f).packageRules ?? []).map((r, i) => ({ f, i, r })));
{
  checks++;
  const name = 'invariant: no internalChecksFilter on a matchUpdateTypes rule (lookup reads it before update types apply)';
  const bad = rules.filter(({ r }) => 'internalChecksFilter' in r && r.matchUpdateTypes);
  if (bad.length) fail(name, bad.map(({ f, i, r }) => `${f} packageRules[${i}] (${JSON.stringify(r.matchUpdateTypes)}): inert; put it on a rule without matchUpdateTypes, or exempt that update type with minimumReleaseAge`).join('\n'));
  else ok(name);
}
{
  checks++;
  const name = 'invariant: every internalChecksFilter none rule keeps GitHub-native auto-merge off (or never automerges)';
  const bad = rules.filter(({ r }) => r.internalChecksFilter === 'none' && r.platformAutomerge !== false && r.automerge !== false);
  if (bad.length) fail(name, bad.map(({ f, i, r }) => `${f} packageRules[${i}] (${r.groupName ?? 'no group'}): opens before the soak, and GitHub would merge it once CI passes`).join('\n'));
  else ok(name);
}

// ---------------------------------------------------------------------------
// The three runtime groups: lookup unfiltered, branch merged by Renovate
// ---------------------------------------------------------------------------
const nvmrc = { manager: 'nvm', depName: 'node', packageName: 'node', datasource: 'node-version', packageFile: '.nvmrc' };
const engines = { manager: 'npm', depType: 'engines', depName: 'node', packageName: 'node', datasource: 'node-version', packageFile: 'package.json' };
const pnpmPm = { manager: 'npm', depType: 'packageManager', depName: 'pnpm', packageName: 'pnpm', datasource: 'npm', packageFile: 'package.json' };
const image = (depName) => ({ manager: 'dockerfile', depName, packageName: depName, datasource: 'docker', packageFile: 'Dockerfile' });
const pyproject = { manager: 'pep621', depType: 'requires-python', depName: 'python', packageName: 'python', datasource: 'python-version', packageFile: 'pyproject.toml' };
const goToolchain = { manager: 'gomod', depType: 'toolchain', depName: 'go', packageName: 'go', datasource: 'golang-version', packageFile: 'go.mod' };

const chains = {
  'youth-activity-scheduler': ['automerge.json', 'node.json', 'python.json', 'docker.json'],
  'doc-scanner (:alpine)': ['automerge.json', 'node.json', 'docker.json', 'alpine.json'],
  'trip-tracker': ['automerge.json', 'python.json', 'docker.json'],
  labelprint: ['automerge.json', 'go.json', 'docker.json', 'alpine.json'],
};
// `filter` is the soak filter each member must get at lookup. pnpm stays
// `strict` on purpose (node.json): it releases every 1-3 days, so under `none`
// the branch's soak would restart with each one; under `strict` it takes its
// newest soaked release instead.
const groups = [
  { group: 'toolchain-versions', chain: 'youth-activity-scheduler', members: [[nvmrc, 'none'], [engines, 'none'], [image('node'), 'none'], [pnpmPm, 'strict']] },
  // :alpine gates the node image to review (alpine.json), so that branch never automerges.
  { group: 'toolchain-versions', chain: 'doc-scanner (:alpine)', automerge: false, members: [[nvmrc, 'none'], [image('docker.io/library/node'), 'none'], [pnpmPm, 'strict']] },
  { group: 'python runtime', chain: 'trip-tracker', members: [[pyproject, 'none'], [image('python'), 'none']] },
  { group: 'go toolchain', chain: 'labelprint', members: [[goToolchain, 'none'], [image('golang'), 'none']] },
];
const asUpgrade = (cfg, dep, group) => ({ ...cfg, ...dep, branchName: `renovate/${group.replace(' ', '-')}`, newVersion: '9.9.9', updateType: 'patch' });
// Every branch config the loop below builds, for the rebase checks after it.
const builtBranches = [];

for (const g of groups) {
  checks++;
  const name = `${g.group} (${g.chain}): soak cannot split it, and Renovate, not GitHub, merges it`;
  const cfg = consumerConfig(chains[g.chain]);
  const wrong = [];
  const upgrades = [];
  for (const [dep, filter] of g.members) {
    const atLookup = await applyPackageRules({ ...cfg, ...dep });
    if (atLookup.internalChecksFilter !== filter) wrong.push(`${dep.manager} ${dep.depName}: internalChecksFilter ${atLookup.internalChecksFilter} at lookup, want ${filter}`);
    const typed = await applyPackageRules({ ...cfg, ...dep, updateType: 'patch' });
    if (typed.groupName !== g.group) wrong.push(`${dep.manager} ${dep.depName}: groupName ${JSON.stringify(typed.groupName)}`);
    if (typed.platformAutomerge !== false) wrong.push(`${dep.manager} ${dep.depName}: platformAutomerge ${typed.platformAutomerge}`);
    // Checked per member as well: generateBranchConfig takes it from the lead,
    // and pnpm never leads in the sort, so the branch checks below can't see it.
    if (typed.rebaseWhen !== 'conflicted') wrong.push(`${dep.manager} ${dep.depName}: rebaseWhen ${typed.rebaseWhen} (see the rebase checks below)`);
    upgrades.push(asUpgrade(typed, dep, g.group));
  }
  // generateBranchConfig takes platformAutomerge from whichever upgrade sorts
  // first, so every member must carry it: try each one in the lead.
  for (let i = 0; i < upgrades.length; i++) {
    const lead = [upgrades[i], ...upgrades.filter((_, j) => j !== i)].map((u) => ({ ...u }));
    const branch = generateBranchConfig(lead);
    const who = `${branch.upgrades[0].manager} ${branch.upgrades[0].depName}`;
    // generateBranchConfig re-sorts, so two leads can build the same branch.
    const label = `${g.group} (${g.chain}) led by ${who}`;
    if (!builtBranches.some((b) => b.label === label)) builtBranches.push({ label, branch });
    const want = g.automerge ?? true;
    if (branch.automerge !== want) wrong.push(`led by ${who}: branch automerge ${branch.automerge}, want ${want}`);
    if (getPlatformPrOptions(branch).usePlatformAutomerge) wrong.push(`led by ${who}: GitHub-native auto-merge would be armed; it ignores renovate/stability-days`);
  }
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}
{
  // @types/node MAJORS join toolchain-versions (node.json) and can lead that
  // major branch, so they must carry the same rebaseWhen as the runtime members.
  checks++;
  const name = 'toolchain-versions: an @types/node major joins with rebaseWhen conflicted';
  const cfg = consumerConfig(chains['youth-activity-scheduler']);
  const dep = { manager: 'npm', depType: 'devDependencies', depName: '@types/node', packageName: '@types/node', datasource: 'npm', packageFile: 'package.json' };
  const typed = await applyPackageRules({ ...cfg, ...dep, updateType: 'major' });
  if (typed.groupName !== 'toolchain-versions' || typed.rebaseWhen !== 'conflicted')
    fail(name, `groupName ${JSON.stringify(typed.groupName)}, rebaseWhen ${typed.rebaseWhen}`);
  else ok(name);
}
{
  // Control: the defaults really arm GitHub auto-merge, and everything else
  // keeps it. Without this, the checks above would pass on a config that
  // never had platformAutomerge on at all.
  checks++;
  const name = 'control: any other automerged group still uses GitHub-native auto-merge';
  const cfg = consumerConfig(chains['youth-activity-scheduler']);
  const dep = { manager: 'npm', depType: 'devDependencies', depName: 'vite', packageName: 'vite', datasource: 'npm', packageFile: 'package.json' };
  const typed = await applyPackageRules({ ...cfg, ...dep, updateType: 'minor' });
  const branch = generateBranchConfig([{ ...typed, ...dep, branchName: 'renovate/vite', newVersion: '9.9.9', updateType: 'minor' }]);
  if (branch.automerge !== true || !getPlatformPrOptions(branch).usePlatformAutomerge)
    fail(name, `automerge ${branch.automerge}, usePlatformAutomerge ${getPlatformPrOptions(branch).usePlatformAutomerge}`);
  else ok(name);
  builtBranches.push({ label: 'control: vite (GitHub-native auto-merge)', branch, control: true });
}

// ---------------------------------------------------------------------------
// This repo's own `.mcp.json` pins (renovate.json)
//
// An MCP server runs on the maintainer's machine, so a bump may only automerge
// if test/rcd-smoke.mjs ran the new version first. That test covers rcd alone:
// any other server, and an rcd major, must wait for review. GitHub-native
// auto-merge is fine here: the PR opens only after the soak (strict filter),
// and the smoke test runs inside the required `renovate-config-validator` job.
// ---------------------------------------------------------------------------
{
  const cfg = consumerConfig(['automerge.json', 'renovate.json']);
  const pin = (depName) => ({ manager: 'custom.regex', depName, packageName: depName, datasource: 'npm', packageFile: '.mcp.json' });
  const rcd = pin('@renovate-config-debugger/cli');
  const cases = [
    { dep: rcd, updateType: 'minor', group: 'rcd', automerge: true },
    { dep: rcd, updateType: 'patch', group: 'rcd', automerge: true },
    { dep: rcd, updateType: 'major', group: undefined, automerge: false },
    { dep: pin('some-other-mcp'), updateType: 'minor', group: 'mcp servers', automerge: false },
    { dep: pin('some-other-mcp'), updateType: 'major', group: 'mcp servers', automerge: false },
  ];
  for (const { dep, updateType, group, automerge } of cases) {
    checks++;
    const name = `.mcp.json: ${dep.depName} ${updateType} ${automerge ? 'automerges on its own branch, weekly, after the soak' : 'waits for review'}`;
    const typed = await applyPackageRules({ ...cfg, ...dep, updateType });
    const wrong = [];
    if ((typed.groupName ?? undefined) !== group) wrong.push(`groupName ${JSON.stringify(typed.groupName)}, want ${JSON.stringify(group)}`);
    if (Boolean(typed.automerge) !== automerge) wrong.push(`automerge ${typed.automerge}, want ${automerge}`);
    const review = (typed.addLabels ?? []).includes('needs-review');
    if (review === automerge) wrong.push(`needs-review label ${review}, want ${!automerge}`);
    if (typed.internalChecksFilter !== 'strict' || !typed.minimumReleaseAge || typed.minimumReleaseAge === '0 days')
      wrong.push(`soak: internalChecksFilter ${typed.internalChecksFilter}, minimumReleaseAge ${typed.minimumReleaseAge}`);
    if (automerge && JSON.stringify(typed.schedule) !== '["on monday"]') wrong.push(`schedule ${JSON.stringify(typed.schedule)}, want ["on monday"]`);
    if (wrong.length) fail(name, wrong.join('\n'));
    else ok(name);
  }
}

// ---------------------------------------------------------------------------
// Behind main but not conflicted: Renovate keeps the branch, so it can merge
//
// Renovate automerges a PR only on a run that pushes NOTHING to its branch
// (update/branch/index.ts: `config.ignoreTests === true || !commitSha`). Under
// `rebaseWhen: auto` with automerge on, that resolves to `behind-base-branch`:
// a branch behind main is rebased, CI restarts, and the merge waits for a
// later run. GitHub-native auto-merge never waited, because GitHub merged on
// green right away. With it off, these groups merge only on a run where main
// has not moved since the branch was last pushed, and the other PRs that GitHub
// merges minutes after every run keep moving main. house-manager #808,
// youth-activity-scheduler #810 and unifi-protect-mcp #413 (pnpm 12.27.0,
// 2026-12-09) sat green with the soak passed, 1-3 commits behind main.
// `rebaseWhen: conflicted` keeps the branch. Every consumer ruleset has
// `strict_required_status_checks_policy: false`, so GitHub accepts the merge
// from behind. A real conflict still rebases.
//
// This drives Renovate's own reuse decision over a stubbed SCM.
// ---------------------------------------------------------------------------
let scmState = { behind: false, conflicted: false };
Object.assign(LocalFs.prototype, {
  branchExists: async () => true,
  isBranchBehindBase: async () => scmState.behind,
  isBranchModified: async () => false,
  isBranchConflicted: async () => scmState.conflicted,
});
setPlatformApi('local');
const reuse = async (branch, state) => {
  scmState = state;
  return (await shouldReuseExistingBranch({ ...branch, baseBranch: 'main' }, null)).reuseExistingBranch;
};
if (builtBranches.filter((b) => !b.control).length < groups.length) bindFail(`Expected at least ${groups.length} runtime-group branch configs, got ${builtBranches.length}; the group loop changed.`);
for (const { label, branch, control } of builtBranches) {
  checks++;
  const wrong = [];
  const behind = await reuse(branch, { behind: true, conflicted: false });
  // Conflict alone, branch otherwise current, so being behind can't be what triggers the rebase.
  const conflicted = await reuse(branch, { behind: false, conflicted: true });
  if (control) {
    // Without this the checks below could pass on a stub that never reports "behind".
    const name = `${label}: a behind branch is rebased (GitHub merges it anyway)`;
    if (behind !== false) wrong.push(`behind main: reuseExistingBranch ${behind}, want false (rebase)`);
    if (wrong.length) fail(name, wrong.join('\n'));
    else ok(name);
    continue;
  }
  const name = `${label}: behind main is kept for Renovate to merge, a conflict still rebases`;
  if (branch.rebaseWhen !== 'conflicted') wrong.push(`branch rebaseWhen ${JSON.stringify(branch.rebaseWhen)}, want "conflicted"`);
  if (behind !== true) wrong.push('behind main: Renovate would rebase it, push a commit, and skip the merge this run');
  if (conflicted !== false) wrong.push(`conflicted: reuseExistingBranch ${conflicted}, want false (rebase)`);
  if (wrong.length) fail(name, wrong.join('\n'));
  else ok(name);
}

// ---------------------------------------------------------------------------
// toolchain-versions through Node 26.14.0's real timeline
//
// Node shipped 2026-11-30; its Docker images were pushed 2026-12-01 02:42Z.
// Under strict, .nvmrc/engines/pnpm soaked a day before the image, so the
// branch opened without it (house-manager #766, youth-activity-scheduler
// #770; doc-scanner #418 failed ERR_PNPM_UNSUPPORTED_ENGINE for 30 hours).
// Ages are days at the moment of the run; `null` = not pushed yet.
// ---------------------------------------------------------------------------
const DAY = 86_400_000;
const toolchainMembers = [
  { dep: nvmrc, from: '26.13.1', to: '26.14.0', clock: 'node' },
  { dep: engines, from: '26.13.1', to: '26.14.0', clock: 'node' },
  { dep: pnpmPm, from: '12.24.0', to: '12.25.1', clock: 'pnpm' },
  { dep: image('node'), from: '26.13.1', to: '26.14.0', clock: 'image' },
];
const timeline = [
  { why: 'release day, image not pushed yet; pnpm\'s only candidate still soaking waits off the branch', ages: { node: 0.5, pnpm: 1, image: null }, kept: 2, stability: 'yellow', automerge: { 'youth-activity-scheduler': true, 'doc-scanner (:alpine)': true } },
  { why: 'image pushed, .nvmrc still soaking: the Node release holds the merge, not the image', ages: { node: 2, pnpm: 4, image: 1.5 }, kept: 4, stability: 'yellow', automerge: { 'youth-activity-scheduler': true, 'doc-scanner (:alpine)': false } },
  { why: '.nvmrc soaked, image pushed a day later (2026-12-03): the exempt image does not restart the soak', ages: { node: 3.1, pnpm: 4, image: 2 }, kept: 4, stability: 'green', automerge: { 'youth-activity-scheduler': true, 'doc-scanner (:alpine)': false } },
  // Node 26.15.0 shipped 2026-12-07; Docker Hub re-pushed node:26.15.0-alpine3.25
  // on 2026-12-09 20:05Z, and pnpm 12.28.0 was published 2026-12-07 21:14Z. A run
  // at 2026-12-10 22:00Z. Before the image exemption this stayed yellow until
  // 2026-12-12 20:05Z (youth-activity-scheduler #810, house-manager #808).
  { why: 'Node 26.15.0, image re-pushed 2 days after the release (2026-12-10)', ages: { node: 3.9, pnpm: 3.03, image: 1.08 }, kept: 4, stability: 'green', automerge: { 'youth-activity-scheduler': true, 'doc-scanner (:alpine)': false } },
  { why: 'every member soaked (2026-12-04)', ages: { node: 4.3, pnpm: 5, image: 3.2 }, kept: 4, stability: 'green', automerge: { 'youth-activity-scheduler': true, 'doc-scanner (:alpine)': false } },
];
for (const chain of ['youth-activity-scheduler', 'doc-scanner (:alpine)']) {
  const cfg = consumerConfig(chains[chain]);
  for (const t of timeline) {
    checks++;
    const name = `toolchain-versions timeline (${chain}): ${t.why}`;
    const wrong = [];
    const upgrades = [];
    for (const m of toolchainMembers) {
      const age = t.ages[m.clock];
      if (age === null) continue;
      const atLookup = await applyPackageRules({ ...cfg, ...m.dep });
      if (atLookup.enabled === false) continue;
      const versioning = getVersioning(atLookup.versioning);
      const releases = [{ version: m.to, releaseTimestamp: new Date(Date.now() - age * DAY).toISOString() }];
      const { release, pendingChecks } = await filterInternalChecks({ ...atLookup, currentVersion: m.from }, versioning, 'non-major', releases);
      const updateType = classifyRelease(versioning, m.from, release.version);
      const typed = await applyPackageRules({ ...cfg, ...m.dep, updateType });
      upgrades.push({ ...typed, ...m.dep, branchName: 'renovate/toolchain-versions', newVersion: release.version, releaseTimestamp: release.releaseTimestamp, pendingChecks, updateType });
    }
    if (upgrades.every((u) => u.pendingChecks)) wrong.push('every member is pending, so no branch would open at all');
    const branch = generateBranchConfig(upgrades.map((u) => ({ ...u })));
    if (branch.upgrades.length !== t.kept) wrong.push(`branch kept ${branch.upgrades.length} of ${t.kept}: ${JSON.stringify(branch.upgrades.map((u) => `${u.manager} ${u.depName}`))}`);
    const stability = branch.upgrades.some((u) => checkMinimumReleaseAge(u, u.releaseTimestamp).isPending) ? 'yellow' : 'green';
    if (stability !== t.stability) wrong.push(`renovate/stability-days ${stability}, expected ${t.stability}`);
    if (branch.automerge !== t.automerge[chain]) wrong.push(`branch automerge ${branch.automerge}, expected ${t.automerge[chain]}`);
    const github = getPlatformPrOptions(branch).usePlatformAutomerge;
    if (github) wrong.push('GitHub-native auto-merge armed: it would merge on green CI regardless of stability-days, and stay armed after the image adds needs-review');
    const renovateMerges = branch.automerge && stability === 'green';
    if (wrong.length) fail(name, wrong.join('\n'));
    else ok(`${name} (${branch.upgrades.length} members, stability-days ${stability}, ${renovateMerges ? 'Renovate merges' : 'waits'})`);
  }
}

// ---------------------------------------------------------------------------
// Which Node member carries the soak
//
// Docker Hub dates a tag by `tag_last_pushed`, the LATEST push, and re-pushes
// official images on every base rebuild, so the image's age measures rebuild
// churn, not the Node release. node.json exempts the Dockerfile image, as
// python.json and go.json do theirs; .nvmrc and engines (node-version, dated by
// Node's release list) keep the fleet soak, and with it the 7 days on a major.
// ---------------------------------------------------------------------------
// Exact, not rounded, so a soak of a few minutes or hours can't pass as 0. The
// buffer is nulled: this file starts from Renovate's option defaults, whose
// minimumReleaseAgeBuffer adds minutes on top of any non-zero soak.
const soakDays = (res) => checkMinimumReleaseAge({ ...res, minimumReleaseAgeBuffer: null }, new Date().toISOString()).minimumReleaseAgeMs / DAY;
const composeNode = { manager: 'docker-compose', depName: 'node', packageName: 'node', datasource: 'docker', packageFile: 'compose.yaml' };
const nodeSoaks = [
  { dep: nvmrc, updateType: 'patch', days: 3, why: '.nvmrc carries the soak (Node release date)' },
  { dep: nvmrc, updateType: 'major', days: 7, why: '.nvmrc carries the 7-day major soak' },
  { dep: engines, updateType: 'minor', days: 3, why: 'engines.node carries the soak' },
  { dep: image('node'), updateType: 'patch', days: 0, why: 'the Dockerfile node image is exempt (Docker Hub re-dates it)' },
  { dep: image('node'), updateType: 'minor', days: 0, why: 'exempt on a minor too' },
  { dep: image('node'), updateType: 'major', days: 0, why: 'exempt on a major: .nvmrc carries the 7 days' },
  { dep: image('docker.io/library/node'), updateType: 'patch', days: 0, why: 'the qualified spelling is exempt too' },
  { dep: composeNode, updateType: 'patch', days: 3, why: 'a node image outside a Dockerfile keeps the soak' },
  { dep: image('nodered/node-red'), updateType: 'patch', days: 3, why: 'a look-alike image keeps the soak' },
  { dep: pnpmPm, updateType: 'patch', days: 3, why: 'pnpm keeps the soak' },
];
for (const chain of ['youth-activity-scheduler', 'doc-scanner (:alpine)']) {
  const cfg = consumerConfig(chains[chain]);
  for (const s of nodeSoaks) {
    checks++;
    const name = `toolchain-versions soak (${chain}): ${s.dep.manager} ${s.dep.depName} (${s.updateType}) — ${s.why}`;
    const res = await applyPackageRules({ ...cfg, ...s.dep, updateType: s.updateType });
    const days = soakDays(res);
    if (days !== s.days) fail(name, `expected ${s.days} days, got ${days} (minimumReleaseAge ${JSON.stringify(res.minimumReleaseAge)})`);
    else ok(name);
  }
}

// ---------------------------------------------------------------------------
// apk-arch-rerun callers: this repo's own `main` digest is not soaked
//
// Callers pin `owine/renovate-config/.github/workflows/apk-arch-rerun.yml@<sha>
// # main`. The github-digest datasource dates the `main` branch by its head
// commit, and lookup/digest.ts soaks the digest bump against that date, so
// each commit to main restarted a 3-day clock that main never let run out.
// doc-scanner, ha-hetrixtools-agent and nut-cgi sat on cd2f3e0 from
// 2026-12-04 to 2026-12-20; the other three moved only when ticked. This
// drives Renovate's own lookup gate with a head commit an hour old.
// ---------------------------------------------------------------------------
const { applyMinimumReleaseAgeToDigestUpdate } = await load('workers/repository/process/lookup/digest.js');
const caller = { manager: 'github-actions', depType: 'workflow', depName: 'owine/renovate-config', packageName: 'owine/renovate-config', datasource: 'github-digest', currentValue: 'main', currentDigest: 'cd2f3e0e220ecc8fe59b6127669d2293ad9f5389', packageFile: '.github/workflows/apk-arch-rerun.yml' };
const otherWorkflow = { ...caller, depName: 'some-org/shared-workflows', packageName: 'some-org/shared-workflows' };
const checkout = { manager: 'github-actions', depType: 'action', depName: 'actions/checkout', packageName: 'actions/checkout', datasource: 'github-tags', currentValue: 'v7.0.1', currentDigest: '3d3c42e5aac5ba805825da76410c181273ba90b1', packageFile: '.github/workflows/ci.yml' };
const digestSoaks = [
  { dep: caller, updateType: 'digest', pending: false, why: 'the caller digest bump opens as soon as main moves' },
  { dep: caller, updateType: 'pinDigest', pending: false, why: 'the first pin of `@main` is not held either' },
  { dep: otherWorkflow, updateType: 'digest', pending: true, why: 'a third-party reusable workflow keeps the soak' },
  { dep: checkout, updateType: 'digest', pending: true, why: 'an Action digest refresh keeps the soak' },
];
for (const chain of ['doc-scanner (:alpine)', 'labelprint']) {
  const cfg = consumerConfig(chains[chain]);
  for (const s of digestSoaks) {
    checks++;
    const name = `digest soak (${chain}): ${s.dep.depName} ${s.updateType} — ${s.why}`;
    const config = await applyPackageRules({ ...cfg, ...s.dep });
    const update = { updateType: s.updateType, newValue: s.dep.currentValue, newDigest: 'f'.repeat(40) };
    await applyMinimumReleaseAgeToDigestUpdate(update, config, {}, true, new Date(Date.now() - DAY / 24).toISOString());
    const pending = update.pendingChecks === true;
    if (pending !== s.pending) fail(name, `pendingChecks ${pending}, expected ${s.pending}`);
    else ok(`${name} -> ${pending ? 'pending' : 'opens'}`);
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
