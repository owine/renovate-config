#!/usr/bin/env node
// Behavior tests for Debian-based images: home-assistant.json's `base-debian`
// rule, and docker.json's `Debian release` notice.
//
// WHY THIS EXISTS: a Debian image names its release in the tag
// (`trixie-2026.12.0`, `26.15.1-trixie-slim`), and nothing moves that name.
//   - `base-debian` needs its own versioning to be updated at all. If the regex
//     stops matching upstream's tags, updates just stop: no error, and the
//     validator stays green.
//   - Elsewhere docker versioning freezes the name silently, so docker.json
//     puts a notice on the Dependency Dashboard. It must appear once a newer
//     release is OUT, never for a testing release, and never as a PR: a PR
//     would write the new name beside the old release's digest.
//
// THE CLOCK IS FIXED. Renovate's `debian` versioning reads today's date to
// decide what is released, so on the real clock these cases would start failing
// the day Debian 14 ships. Renovate reads the time through luxon, which calls
// Date.now, so that is replaced once the dist is loaded (some modules check
// timestamps against the clock on import). It only moves FORWARD: the
// versioning caches its rolling-release table for a day.
//
// Same approach as alpine-line.mjs: the real extractors, package-rule engine,
// lookup filters, branch builder and auto-replacer out of the Renovate dist the
// validate workflow's container ships.
//
// Locally:  npm i renovate && RENOVATE_DIST=./node_modules/renovate/dist node test/debian-images.mjs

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
const { matchVersionCompatibility, restoreVersionCompatibility } = await load('workers/repository/process/lookup/version-compatibility.js');
const { applyVersionCompatibility } = await load('modules/datasource/common.js');
const { filterVersions } = await load('workers/repository/process/lookup/filter.js');
const { groupReleasesIntoBuckets } = await load('workers/repository/process/lookup/bucket.js');
const { filterInternalChecks } = await load('workers/repository/process/lookup/filter-checks.js');
const { classifyRelease } = await load('workers/repository/process/lookup/update-type.js');
const { generateBranchConfig } = await load('workers/repository/updates/generate.js');
const { doAutoReplace } = await load('workers/repository/update/branch/auto-replace.js');
const { getConfig: getDefaults } = await load('config/defaults.js');
const { matchRegexOrGlobList } = await load('util/string-match.js');
const { default: dataFiles } = await load('data-files.generated.js');
const { GlobalConfig } = await load('config/global.js');
const { init } = await load('logger/index.js');
await init();

let now = Date.parse('2025-07-01T00:00:00Z'); // trixie was released 2025-08-09
Date.now = () => now;

const workspace = mkdtempSync(join(tmpdir(), 'renovate-debian-images-'));
GlobalConfig.set({ localDir: workspace });
process.on('exit', () => rmSync(workspace, { recursive: true, force: true }));

const preset = (f) => JSON.parse(readFileSync(join(HERE, '..', f), 'utf8'));
const def = preset('default.json');
const FIXTURE = 'debian-images.Dockerfile.txt';
const content = readFileSync(join(HERE, 'fixtures', FIXTURE), 'utf8');
const DAY = 86_400_000;

const failures = [];
let checks = 0;
// `wrong` is a list of what is off; empty means the check passed.
const report = (name, wrong) => {
  checks++;
  if (wrong.length) failures.push(`${name}\n    ${wrong.join('\n').replace(/\n/g, '\n    ')}`);
  else console.log(`  ok  ${name}`);
};
const finish = (code) => {
  for (const f of failures) console.error(`  FAIL ${f}\n`);
  process.exit(code);
};
const bindFail = (msg) => {
  console.error(`\n${msg}\n`);
  finish(2);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------
// Binding
// ---------------------------------------------------------------------------
const cm = (preset('docker.json').customManagers ?? []).find((m) => m.depTypeTemplate === 'debian-release');
if (!cm) bindFail("docker.json has no customManager with depTypeTemplate 'debian-release'; the checks below cannot bind.");

// Built-in rules come first. An empty result is a binding failure, not a pass.
const builtin = (await resolveConfigPresets({ extends: [...def.extends, ...preset('docker.json').extends] }))?.config?.packageRules ?? [];
if (!builtin.length) bindFail("Resolved default.json's extends but got no built-in packageRules; resolveConfigPresets changed its return shape.");

let calendar;
try {
  calendar = Object.values(JSON.parse(dataFiles.get('data/debian-distro-info.json')));
} catch (err) {
  bindFail(`Cannot read Renovate's Debian release calendar: ${err.message}`);
}
if (!calendar.some((r) => r.series === 'trixie' && r.release === '2025-08-09'))
  bindFail("Renovate's Debian release calendar no longer dates trixie 2025-08-09; the fixed clock below relies on it.");

// Each Debian consumer's real extends order.
const consumers = {
  'ha-t3rminal': ['automerge.json', 'python.json', 'docker.json', 'node.json', 'home-assistant.json'],
  'youth-activity-scheduler': ['automerge.json', 'node.json', 'python.json', 'docker.json'],
  'trip-tracker': ['automerge.json', 'python.json', 'docker.json'],
};
// Renovate's defaults underneath, as in a real run: `ignoreUnstable`, which
// keeps a testing Debian out, is one of them.
const { packageRules: _builtinDefaults, ...defaults } = getDefaults();
const { extends: _e, packageRules: _r, customManagers: _c, description: _d, ...baseline } = def;
const consumerConfig = (files) => ({
  ...defaults,
  ...baseline,
  semanticCommits: 'enabled', // :semanticCommits, which default.json extends
  packageRules: [...builtin, ...def.packageRules, ...files.flatMap((f) => preset(f).packageRules ?? [])],
});
const HA = consumerConfig(consumers['ha-t3rminal']);

// Renovate's own lookup steps, in its order. `ages` is in days; a tag without
// one gets no timestamp, as GHCR gives none.
const proposals = async (cfg, dep, tags, ages = {}) => {
  const c = await applyPackageRules({ ...cfg, ...dep });
  const versioning = getVersioning(c.versioning ?? 'docker'); // the datasource's default
  const split = matchVersionCompatibility(c);
  const compareValue = split?.compareValue ?? c.currentValue;
  const all = tags.map((version) => ({ version, ...(version in ages && { releaseTimestamp: new Date(now - ages[version] * DAY).toISOString() }) }));
  const { releases } = split ? applyVersionCompatibility({ releases: all }, c.versionCompatibility, split.currentCompatibility) : { releases: all };
  const usable = filterVersions(c, compareValue, null, releases.filter((r) => versioning.isVersion(r.version)), versioning).filter((r) => versioning.isCompatible(r.version, compareValue));
  const out = [];
  for (const [bucket, rs] of Object.entries(groupReleasesIntoBuckets(c, compareValue, usable, versioning))) {
    const { release, pendingChecks } = await filterInternalChecks(c, versioning, bucket, rs.sort((a, b) => versioning.sortVersions(a.version, b.version)));
    if (!release) continue;
    const updateType = classifyRelease(versioning, compareValue, release.version);
    const newValue = versioning.getNewValue({ currentValue: compareValue, rangeStrategy: 'replace', currentVersion: compareValue, newVersion: release.version }) ?? release.version;
    const update = { newValue, updateType, pendingChecks, newVersion: release.version, newMajor: versioning.getMajor(release.version) };
    if (split) restoreVersionCompatibility({ ...c, currentCompatibility: split.currentCompatibility }, compareValue, [update]);
    out.push({ ...update, cfg: await applyPackageRules({ ...cfg, ...dep, updateType }) });
  }
  return out;
};
const brief = (ps) => ps.map((p) => `${p.newValue} ${p.updateType}${p.pendingChecks ? ' (pending)' : ''}`);

// ---------------------------------------------------------------------------
// The notice's manager
// ---------------------------------------------------------------------------
report(
  'manager: file patterns mirror the built-in dockerfile manager exactly',
  same(cm.managerFilePatterns, dockerfileDefaults.managerFilePatterns) ? [] : [`docker.json ${JSON.stringify(cm.managerFilePatterns)}\nbuilt-in    ${JSON.stringify(dockerfileDefaults.managerFilePatterns)}`],
);
report(
  'manager: anchored to line start, `[ \\t]` separators, no inline flags or lookarounds',
  cm.matchStrings.flatMap((s) => [
    ...(s.startsWith('(?:^|\\n)[ \\t]*') ? [] : ['not anchored with (?:^|\\n)[ \\t]*']),
    ...(s.includes('\\s') ? ['uses \\s (matches newlines; PR #4)'] : []),
    ...(/\(\?[a-z]+\)/.test(s) ? ['uses an inline flag (breaks under the native-RegExp fallback)'] : []),
    ...(/\(\?<?[=!]/.test(s) ? ['uses a lookaround (RE2 rejects it, so the manager would extract nothing)'] : []),
  ]),
);
{
  const patterns = [
    dockerfileDefaults.managerFilePatterns,
    ...readdirSync(join(HERE, '..')).filter((f) => f.endsWith('.json')).flatMap((f) => (preset(f).customManagers ?? []).map((m) => m.managerFilePatterns)),
  ];
  report("manager: the fixture is never live to this repo's own Renovate", patterns.some((p) => matchRegexOrGlobList(`test/fixtures/${FIXTURE}`, p)) ? [`a pattern matches test/fixtures/${FIXTURE}`] : []);
}
{
  // A name Renovate knows and the regex lacks is a release the notice never
  // sees: an image on it freezes silently, which is what the notice is for.
  const listed = /\(\?<currentValue>([a-z|]+)\)/.exec(cm.matchStrings[0])?.[1].split('|') ?? [];
  const known = calendar.filter((r) => r.created >= '2019-07-06' && r.series !== 'sid').map((r) => r.series);
  report('manager: the listed names are the Debian releases Renovate knows, from bullseye on', [
    ...known.filter((n) => !listed.includes(n)).map((n) => `Renovate knows '${n}' but the regex does not: add it to docker.json's matchStrings`),
    ...listed.filter((n) => !known.includes(n)).map((n) => `the regex lists '${n}', which Renovate's calendar does not have`),
  ]);
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------
const deps = (extractRegex(content, 'Dockerfile', cm)?.deps ?? []).map((d) => {
  normalizeDepNames(d);
  return { ...d, manager: 'regex', packageFile: 'Dockerfile' };
});
{
  // One entry per tag that names a release, in file order. Exactness is the
  // point: a phantom dep is an EXTRA entry.
  const want = ['trixie', 'bookworm', 'trixie', 'trixie', 'trixie', 'trixie', 'trixie'];
  const got = deps.map((d) => d.currentValue);
  report('extraction: one dep per tag that names a Debian release, nothing from comments, floating, Alpine, Ubuntu or look-alike tags', [
    ...(same(got, want) ? [] : [`got  ${JSON.stringify(deps.map((d) => d.replaceString?.trim()))}\nwant ${JSON.stringify(want)}`]),
    ...deps.filter((d) => d.datasource !== 'docker' || d.packageName !== 'debian' || d.versioning !== 'debian' || d.depType !== 'debian-release').map((d) => `bad dep ${JSON.stringify(d)}`),
  ]);
  if (!deps.length) finish(1);
}
const release = (currentValue) => ({ ...deps[0], currentValue });

// ---------------------------------------------------------------------------
// The notice: when it appears, and that it stays a notice
// ---------------------------------------------------------------------------
const DEBIAN_TAGS = ['bullseye', 'bookworm', 'trixie', 'forky', 'duke', 'sid', 'stable', 'oldstable', 'testing', 'latest', 'trixie-slim', 'forky-slim'];
const FRESH = Object.fromEntries(DEBIAN_TAGS.map((t) => [t, 0.1])); // re-pushed hours ago, as Docker Hub's often are
for (const { at, from, want, why } of [
  { at: '2025-07-01', from: 'bookworm', want: [], why: 'trixie exists but is still testing' },
  { at: '2025-08-20', from: 'bookworm', want: ['trixie major'], why: 'trixie is out, and a fresh push does not hold it back' },
  { at: '2026-12-30', from: 'trixie', want: [], why: 'forky is still testing' },
  { at: '2026-12-30', from: 'bullseye', want: ['trixie major'], why: 'two releases behind gives one entry, the newest' },
]) {
  now = Date.parse(`${at}T12:00:00Z`);
  const got = brief(await proposals(HA, release(from), DEBIAN_TAGS, FRESH));
  report(`notice: ${from} on ${at}: ${why}`, same(got, want) ? [] : [`got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`]);
}
for (const [repo, files] of Object.entries(consumers)) {
  const [p] = await proposals(consumerConfig(files), release('bookworm'), DEBIAN_TAGS, FRESH);
  const wrong = [];
  if (!p) wrong.push('no proposal');
  else {
    const branch = generateBranchConfig([{ ...p.cfg, newValue: p.newValue, newVersion: p.newVersion, newMajor: p.newMajor, isMajor: true, branchName: 'renovate/major-debian-release' }]);
    if (branch.dependencyDashboardApproval !== true) wrong.push(`dependencyDashboardApproval ${branch.dependencyDashboardApproval}: Renovate would open a PR with a stale digest`);
    if (branch.automerge !== false) wrong.push(`automerge ${branch.automerge}`);
    if (p.cfg.groupName !== 'Debian release') wrong.push(`groupName ${JSON.stringify(p.cfg.groupName)}`);
    if (p.cfg.enabled === false) wrong.push('disabled');
    if (!p.cfg.addLabels?.includes('needs-review')) wrong.push(`addLabels ${JSON.stringify(p.cfg.addLabels)}`);
    if (!p.cfg.prBodyNotes?.some((n) => n.includes('digest'))) wrong.push('no digest warning in prBodyNotes');
    // Renovate lowercases the topic (commitMessageLowerCase).
    if (branch.prTitle !== 'deps: update debian release to trixie') wrong.push(`title ${JSON.stringify(branch.prTitle)}`);
  }
  report(`notice: dashboard approval only, never automerged (${repo})`, wrong);
}
{
  // Ticking the checkbox by mistake must still leave a valid Dockerfile: the
  // name changes on the dep's own line, everything else stays.
  writeFileSync(join(workspace, 'Dockerfile'), content);
  const depIndex = deps.findIndex((d) => d.currentValue === 'bookworm');
  const after = await doAutoReplace({ ...cm, ...deps[depIndex], manager: 'regex', packageFile: 'Dockerfile', depIndex, baseDeps: deps, newValue: 'trixie' }, content, false, true);
  report('notice: a ticked checkbox changes only the name, on one line', after === content.replace('ARG QUOTED="debian:bookworm-slim"', 'ARG QUOTED="debian:trixie-slim"') ? [] : ['auto-replace changed something else']);
}

// ---------------------------------------------------------------------------
// The native deps beside it: base-debian moves by date, node and python keep
// their groups, and none of them changes Debian release.
// ---------------------------------------------------------------------------
const native = ((await extractDockerfile(content, 'Dockerfile', {}))?.deps ?? []).map((d) => ({ ...d, packageName: d.packageName ?? d.depName, manager: 'dockerfile', packageFile: 'Dockerfile' }));
const image = (name, currentValue) => {
  const d = native.find((x) => x.packageName === name);
  if (!d) bindFail(`the dockerfile manager no longer extracts ${name} from the fixture`);
  return { ...d, currentValue };
};
const BASE = 'ghcr.io/home-assistant/base-debian';
// GHCR's real tags (2026-12-30), plus synthetic 2027 and forky ones.
const BASE_TAGS = ['trixie', 'latest', 'bookworm', 'trixie-2026.10.3', 'trixie-2026.11.0', 'bookworm-2026.11.1', 'trixie-2026.11.1', 'bookworm-2026.12.0', 'trixie-2026.12.0'];
const NEXT_YEAR = [...BASE_TAGS, 'trixie-2027.01.0', 'forky-2027.08.0', 'bookworm-2027.01.0'];
for (const { from, tags, want, why } of [
  { from: 'trixie-2026.10.3', tags: BASE_TAGS, want: ['trixie-2026.12.0 minor'], why: 'the newest date on the same Debian release' },
  { from: 'trixie-2026.11.0', tags: BASE_TAGS.filter((t) => !t.includes('2026.12')), want: ['trixie-2026.11.1 patch'], why: 'a rebuild within the month' },
  { from: 'trixie-2026.12.0', tags: BASE_TAGS, want: [], why: 'up to date: nothing from bookworm or the bare tags' },
  { from: 'trixie-2026.12.0', tags: NEXT_YEAR, want: ['trixie-2027.01.0 major'], why: 'a new year is major, and forky is never offered' },
]) {
  const got = brief(await proposals(HA, image(BASE, from), tags));
  report(`base-debian: ${from}: ${why}`, same(got, want) ? [] : [`got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`]);
}
{
  const wrong = [];
  for (const updateType of ['minor', 'patch', 'digest', 'major']) {
    const r = await applyPackageRules({ ...HA, ...image(BASE, 'trixie-2026.12.0'), updateType });
    const reviewed = updateType === 'major';
    if (r.automerge !== !reviewed) wrong.push(`${updateType}: automerge ${r.automerge}`);
    if (!!r.addLabels?.includes('needs-review') !== reviewed) wrong.push(`${updateType}: addLabels ${JSON.stringify(r.addLabels)}`);
    if (!reviewed && r.groupName !== 'dockerfile bases') wrong.push(`${updateType}: groupName ${JSON.stringify(r.groupName)}`);
    if (r.pinDigests !== true) wrong.push(`${updateType}: pinDigests ${r.pinDigests}`);
  }
  report('base-debian: non-majors automerge with the base images, a major waits for review', wrong);
}
for (const [name, from, tags, want, group] of [
  ['node', '26.12.1-trixie-slim', ['26.15.1-trixie-slim', '26.15.1-forky-slim', '26.15.1-slim', '26.15.1-alpine3.25'], '26.15.1-trixie-slim', 'toolchain-versions'],
  ['docker.io/library/python', '3.15.0-slim-trixie', ['3.15.3-slim-trixie', '3.15.3-slim-forky', '3.15.3-slim', '3.15.3-trixie'], '3.15.3-slim-trixie', 'python runtime'],
]) {
  const ps = await proposals(HA, image(name, from), tags, Object.fromEntries(tags.map((t) => [t, 30])));
  const got = ps.map((p) => p.newValue);
  report(`${name}: ${from} keeps its suffix and its group`, [
    ...(same(got, [want]) ? [] : [`got ${JSON.stringify(got)}, want ${JSON.stringify([want])}`]),
    ...ps.filter((p) => p.cfg.groupName !== group).map((p) => `groupName ${JSON.stringify(p.cfg.groupName)}, want ${group}`),
  ]);
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n`);
  finish(1);
}
console.log(`\n${checks} checks passed against Renovate at ${DIST}`);
