#!/usr/bin/env node
// Behavior tests for alpine.json's apk abandonment opt-out.
//
// WHY THIS EXISTS: default.json extends config:best-practices, which extends
// abandonments:recommended: a `matchPackageNames: ["*"]` packageRule setting
// `abandonmentThreshold: "1 year"`. The apk datasource dates each release by
// its build on the consumer's pinned Alpine branch, and a stable branch only
// rebuilds a package for a security fix, so a healthy package routinely goes
// a year without one. owine/ha-hetrixtools-agent's Dependency Dashboard (#8)
// listed grep, lm-sensors, nvme-cli and smartmontools as "Abandoned
// Dependencies" on v3.24 although all four are maintained upstream.
// alpine.json switches the check off for `apk` with `abandonmentThreshold:
// null`. `renovate-config-validator --strict` cannot see whether that null
// survives preset merging; this test can.
//
// It resolves each consumer's real extends chain with Renovate's own preset
// resolver, runs the PRE-LOOKUP package-rule pass (the one whose config
// lookup hands to calculateAbandonment), then runs calculateAbandonment
// itself. A docker dep is the control: the fleet's 1-year threshold must
// still apply to every other datasource.
//
// Locally:  npm i renovate && RENOVATE_DIST=./node_modules/renovate/dist node test/abandonment.mjs

import { readFileSync } from 'node:fs';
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

const { getConfig } = await load('config/defaults.js');
const { resolveConfigPresets } = await load('config/presets/index.js');
const { mergeChildConfig } = await load('config/utils.js');
const { applyPackageRules } = await load('util/package-rules/index.js');
const { calculateAbandonment } = await load('workers/repository/process/lookup/abandonment.js');
const { init } = await load('logger/index.js');
await init();

if (typeof calculateAbandonment !== 'function') {
  console.error(
    `\ncalculateAbandonment is not exported from lookup/abandonment.js in the\n` +
      `Renovate release at ${DIST}. This is a LAYOUT problem, not a config\n` +
      `problem: repoint the import and re-run.\n`,
  );
  process.exit(2);
}

const preset = (f) => JSON.parse(readFileSync(join(HERE, '..', f), 'utf8'));

const failures = [];
const fail = (name, msg) => failures.push(`${name}\n    ${msg.replace(/\n/g, '\n    ')}`);
let checks = 0;
const ok = (name) => console.log(`  ok  ${name}`);

// Each preset in a consumer's extends order, its own `extends` resolved the
// way Renovate resolves them (default.json's config:best-practices included).
const chainConfig = async (files) => {
  let config = getConfig();
  for (const f of files) {
    const resolved = await resolveConfigPresets(preset(f));
    const c = resolved?.config ?? resolved;
    if (!c || typeof c !== 'object' || (f === 'default.json' && !(c.packageRules ?? []).length)) {
      console.error(
        `\nresolveConfigPresets(${f}) returned no usable config (top-level keys:\n` +
          `${Object.keys(resolved ?? {}).join(', ') || 'none'}). This is a LAYOUT problem,\n` +
          `not a config problem: its return shape changed in the Renovate release at\n` +
          `${DIST}. Repoint the read above and re-run.\n`,
      );
      process.exit(2);
    }
    config = mergeChildConfig(config, c);
  }
  return config;
};

// The shapes the dashboard flagged, and a docker control.
const apkDep = (depName) => ({ manager: 'dockerfile', datasource: 'apk', depName, packageName: depName, depType: 'install', packageFile: 'Dockerfile', currentValue: '1.0-r0' });
const dockerDep = (depName) => ({ manager: 'dockerfile', datasource: 'docker', depName, packageName: depName, depType: 'final', packageFile: 'Dockerfile', currentValue: '1.0.0' });

// Older than any plausible threshold: ha-hetrixtools-agent's grep on v3.24.
const STALE = '2025-04-12T00:00:00.000Z';

const verdict = async (config, dep) => {
  const res = await applyPackageRules({ ...structuredClone(config), ...dep }, 'pre-lookup');
  const out = calculateAbandonment({ lookupName: dep.packageName, mostRecentTimestamp: STALE, releases: [] }, res);
  return { threshold: res.abandonmentThreshold, isAbandoned: out.isAbandoned === true };
};

const consumers = {
  // owine/ha-hetrixtools-agent, where the dashboard showed the four apk pins.
  'ha-hetrixtools-agent': ['default.json', 'automerge.json', 'docker.json', 'alpine.json', 'home-assistant.json'],
  // The widest app chain (test/group-majors.mjs), so a later preset that
  // resets the threshold would show.
  'widest app chain': ['default.json', 'automerge.json', 'node.json', 'python.json', 'go.json', 'docker.json', 'alpine.json'],
};

for (const [consumer, files] of Object.entries(consumers)) {
  const config = await chainConfig(files);

  // Control first: without the fleet's 1-year threshold the apk assertions
  // below would pass for the wrong reason.
  {
    checks++;
    const name = `${consumer}: a docker dep with no release since ${STALE.slice(0, 10)} is still flagged abandoned`;
    const v = await verdict(config, dockerDep('ghcr.io/home-assistant/base'));
    if (!v.isAbandoned)
      fail(name, `got abandonmentThreshold=${JSON.stringify(v.threshold)}, isAbandoned=false. Either config:best-practices no longer\nextends abandonments:recommended (then the apk checks below prove nothing), or a preset\nnow switches the check off beyond apk, which alpine.json must not do`);
    else ok(`${name} (threshold ${JSON.stringify(v.threshold)})`);
  }

  for (const pkg of ['grep', 'lm-sensors', 'nvme-cli', 'smartmontools']) {
    checks++;
    const name = `${consumer}: apk ${pkg} last built ${STALE.slice(0, 10)} is NOT flagged abandoned`;
    const v = await verdict(config, apkDep(pkg));
    if (v.threshold !== null || v.isAbandoned)
      fail(name, `got abandonmentThreshold=${JSON.stringify(v.threshold)}, isAbandoned=${v.isAbandoned}; alpine.json's apk rule must set\nabandonmentThreshold: null and must not be scoped by matchUpdateTypes (abandonment\nis decided in the pre-lookup pass, before any update type exists)`);
    else ok(name);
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
