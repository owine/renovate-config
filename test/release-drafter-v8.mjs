#!/usr/bin/env node
// Keeps release-drafter-v8.yml in step with release-drafter.yml for as long
// as both exist.
//
// WHY THIS EXISTS: release-drafter v8 renamed the per-entry template
// variables, and it fails the run (exit 1, no draft) when change-template,
// pr-template or commit-template still uses an old one. v7 knows none of the
// new names. Consumers pin the action one repo at a time, so the fleet needs
// both files during the move: release-drafter.yml for the v7 pins,
// release-drafter-v8.yml for the v8 ones. Everything else in them (categories,
// group-changes, replacers, the body template) must stay identical, or a
// repo's release notes change when its pin moves. This test asserts exactly
// that, so the tests that read release-drafter.yml (release-drafter.mjs,
// release-summary.mjs, alpine-line.mjs) cover the v8 file too.
//
// It also mirrors v8's own template check (validateParsedConfig in the
// release-drafter 8.0.0 dist): CI then rejects a template that v8 would
// refuse in every consumer at run time.
//
// When the last consumer is on v8: delete release-drafter.yml and this test,
// and point those three tests at release-drafter-v8.yml.
//
// Locally:  npm i renovate && RENOVATE_DIST=./node_modules/renovate/dist node test/release-drafter-v8.mjs

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const DIST = process.env.RENOVATE_DIST ?? '/usr/local/renovate/dist';
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

const load = async (rel) => {
  const path = join(DIST, rel);
  try {
    return await import(pathToFileURL(path).href);
  } catch (err) {
    console.error(
      `\nCannot import Renovate's dist at ${path}\n` +
        `  ${err.message}\n\n` +
        `This is a LAYOUT problem, not a config problem: the Renovate release this\n` +
        `runs against has moved or renamed that module. Repoint the import and\n` +
        `re-run. Set RENOVATE_DIST to test against a different install.\n`,
    );
    process.exit(2);
  }
};

const { parseSingleYaml } = await load('util/yaml.js');
const read = (name) => parseSingleYaml(readFileSync(join(ROOT, name), 'utf8'));
const v7 = read('release-drafter.yml');
const v8 = read('release-drafter-v8.yml');

const failures = [];
let checks = 0;
const check = (name, pass, msg) => {
  checks++;
  if (pass) console.log(`  ok  ${name}`);
  else failures.push(`${name}\n    ${msg.replace(/\n/g, '\n    ')}`);
};

// The only keys allowed to differ between the files.
const TEMPLATE_KEYS = ['change-template', 'pr-template', 'commit-template'];

console.log('\n[same config apart from the entry templates]');
{
  const strip = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => !TEMPLATE_KEYS.includes(k)));
  const a = strip(v7);
  const b = strip(v8);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  const differing = keys.filter((k) => !isDeepStrictEqual(a[k], b[k]));
  check(
    `every other top-level key is identical (${keys.length} keys)`,
    differing.length === 0,
    `differ: ${differing.join(', ')}\n` +
      'Make the same edit in both files: a consumer must get the same release notes\n' +
      'before and after its release-drafter pin moves to v8.',
  );
}

console.log('\n[v8 PR entries render like v7 entries]');
{
  // v7 change-template variable -> its v8 pr-template name (release-drafter
  // 8.0.0 README, "Change template variables" and the pr-template list).
  const RENAME = {
    $TITLE: '$CHANGE_TITLE',
    $NUMBERS: '$PR_NUMBERS',
    $NUMBER: '$PR_NUMBER',
    $URL: '$PR_URL',
    $BODY: '$PR_BODY',
    $AUTHOR: '$PR_AUTHOR',
    $BASE_REF_NAME: '$PR_BASE_REF_NAME',
    $HEAD_REF_NAME: '$PR_HEAD_REF_NAME',
  };
  const old = v7['change-template'] ?? '';
  const translated = old.replace(/\$[A-Z_]+\b/g, (v) => RENAME[v] ?? `<no v8 name for ${v}>`);
  check(
    `pr-template ${JSON.stringify(v8['pr-template'])} is v7's ${JSON.stringify(old)} renamed`,
    v8['pr-template'] === translated,
    `expected ${JSON.stringify(translated)}`,
  );
  check(
    'v7 sets no pr-template (v7 ignores it, so it would only mislead)',
    !('pr-template' in v7),
    `release-drafter.yml sets pr-template ${JSON.stringify(v7['pr-template'])}`,
  );
  // Commit entries are off (include-commits defaults to false), but if they
  // were turned on, their lines must still be `- ` lines the summary step
  // counts.
  check(
    'the v8 change-template fallback is a `- ` line',
    (v8['change-template'] ?? '').startsWith('- '),
    `got ${JSON.stringify(v8['change-template'])}`,
  );
  check('include-commits is not turned on', v8['include-commits'] !== true, 'release-drafter-v8.yml sets include-commits: true');
}

console.log('\n[v8 accepts the file]');
{
  // Mirror of validateParsedConfig, release-drafter 8.0.0 dist.
  const LEGACY = /\$(?:CATEGORY|TITLE|NUMBERS|NUMBER|AUTHORS|AUTHOR|AUTHOR_URL|BODY|URL|BASE_REF_NAME|HEAD_REF_NAME)\b/g;
  for (const key of TEMPLATE_KEYS) {
    const t = v8[key];
    if (!t) continue;
    const found = [...new Set([...t.matchAll(LEGACY)].map(([m]) => m))];
    check(`${key} uses no variable v8 removed`, found.length === 0, `uses ${found.join(', ')}; v8 exits 1 on this`);
  }
  const contributor = v8['new-contributor-template'] ?? '';
  check(
    'new-contributor-template uses no $NUMBER or $URL',
    !/\$(?:NUMBER|URL)\b/.test(contributor),
    `got ${JSON.stringify(contributor)}`,
  );
  check("sort-by isn't the removed `merged_at`", v8['sort-by'] !== 'merged_at', 'v8 renamed it to `date`');
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n`);
  for (const f of failures) console.error(`  FAIL ${f}\n`);
  process.exit(1);
}
console.log(`\n${checks} checks passed`);
