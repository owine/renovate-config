#!/usr/bin/env node
// owine/renovate-config scripts/rcd-flatten.mjs
//
// Local debugging aid for the `rcd` MCP server (.mcp.json), not copied to
// consumers; in CI only test/rcd-smoke.mjs runs it. rcd's run_config fetches every `github>` preset
// unauthenticated and hits GitHub's 403 rate limit within a few runs, so this
// inlines this repo's presets from THIS checkout instead: the output needs no
// fetch, and it shows rcd your working tree (an unmerged edit), not `main`.
//
// Usage: node scripts/rcd-flatten.mjs [-r] CONSUMER.json
//        node scripts/rcd-flatten.mjs [-r] PRESET[,PRESET...]
//   CONSUMER.json  a consumer's renovate.json(5); its `extends` picks the
//                  presets, so the preset you edited can't be left out
//   PRESET         preset file names without `.json`, in `extends` order,
//                  e.g. default,automerge,node,docker
//   -r             rules only: drop `customManagers` (smaller output, for
//                  questions about which packageRules match a dependency)
// Pass the printed JSON to rcd's run_config as the config text.
//
// Resolves `extends` the way Renovate does, with Renovate's own code from
// RENOVATE_DIST (as test/*.mjs do), else the install behind
// `renovate-config-validator` on PATH: each preset's extends first, then its
// body, merged by mergeChildConfig (only `mergeable` options merge; every
// other key, object or array, replaces). Files parse with Renovate's
// parseJson (JSONC/JSON5). References to this repo, matched by exact repo
// via parsePreset, are inlined from disk. Built-in presets (config:,
// docker:, `:x`, …) stay in `extends`: expanded they are ~220 KB, too big
// for run_config, and rcd resolves them offline. Approximation: they are
// hoisted ahead of everything inlined; a warning names each one that moved.
// Any other preset source (third-party github>, npm, http) is refused,
// because rcd would fetch it. Every `description` is stripped: it changes
// no behavior and dominates the size. Exit 2: bad usage or no Renovate dist.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'owine/renovate-config';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const die = (msg) => { process.stderr.write(`rcd-flatten: ${msg}\n`); process.exit(2); };

function findDist() {
  if (process.env.RENOVATE_DIST) return process.env.RENOVATE_DIST;
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const bin = join(dir, 'renovate-config-validator');
    if (existsSync(bin)) return dirname(realpathSync(bin));
  }
  return '/usr/local/renovate/dist';
}

const args = process.argv.slice(2);
const rulesOnly = args[0] === '-r';
if (rulesOnly) args.shift();
if (args.length !== 1 || args[0].startsWith('-')) {
  const src = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
  const from = src.findIndex((l) => l.startsWith('// Usage:'));
  const to = src.findIndex((l) => l.startsWith('// Pass the printed'));
  die(`\n${src.slice(from, to + 1).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')}`);
}

const dist = findDist();
let mergeChildConfig, parsePreset, parseJson;
try {
  ({ mergeChildConfig } = await import(join(dist, 'config/utils.js')));
  ({ parsePreset } = await import(join(dist, 'config/presets/parse.js')));
  ({ parseJson } = await import(join(dist, 'util/common.js')));
} catch (err) {
  die(`no Renovate dist at ${dist} (${err.code ?? err.message}); set RENOVATE_DIST`);
}
if (![mergeChildConfig, parsePreset, parseJson].every((f) => typeof f === 'function')) {
  die(`Renovate dist at ${dist} moved its exports; update this script`);
}

function load(file) {
  if (!existsSync(file)) die(`no such file ${file}`);
  try {
    return parseJson(readFileSync(file, 'utf8'), file);
  } catch (err) {
    die(`${file} does not parse: ${err.message}`);
  }
}

function strip(cfg) {
  const { description, $schema, ...rest } = cfg;
  for (const key of ['packageRules', 'customManagers']) {
    if (Array.isArray(rest[key])) rest[key] = rest[key].map(({ description: _, ...r }) => r);
  }
  return rest;
}

const builtins = [];
let inlinedAny = false;

function flatten(cfg, from) {
  let out = {};
  for (const ref of cfg.extends ?? []) {
    let p;
    try {
      p = parsePreset(ref);
    } catch (err) {
      die(`${from}: unparseable preset ${ref} (${err.message})`);
    }
    if (p.presetSource === 'internal') {
      if (inlinedAny || builtins.includes(ref)) {
        process.stderr.write(`rcd-flatten: warning: built-in ${ref} (from ${from}) is hoisted ahead of presets merged before it; check it doesn't conflict with them\n`);
      }
      if (!builtins.includes(ref)) builtins.push(ref);
    } else if (['github', 'local'].includes(p.presetSource) && p.repo === REPO) {
      if (p.presetPath) die(`${from}: ${ref} uses a preset path, which this script doesn't map`);
      const file = `${p.presetName}.json`;
      out = mergeChildConfig(out, flatten(load(join(root, file)), file));
    } else {
      die(`${from}: ${ref} is a ${p.presetSource} preset; rcd would fetch it (rate limit). Inline or drop it first`);
    }
  }
  const { extends: _, ...body } = strip(cfg);
  if (Object.keys(body).length) inlinedAny = true;
  return mergeChildConfig(out, body);
}

const input = args[0];
const top = /\.json[c5]?$/.test(input)
  ? flatten(load(resolve(input)), input)
  : flatten({ extends: input.split(',').map((p) => `github>${REPO}:${p}`) }, 'argument');
const result = builtins.length ? { extends: builtins, ...top } : top;
if (rulesOnly) delete result.customManagers;
process.stdout.write(`${JSON.stringify(result)}\n`);
