#!/usr/bin/env node
// Behavior tests for default.json's three customManagers, python.json's
// `uv python install` and `.python-version` managers, and this repo's own `.mcp.json` manager
// (renovate.json).
//
// WHY THIS EXISTS: CI's other gate, `renovate-config-validator --strict`, is a
// SCHEMA check. It cannot tell a working regex from a broken one — every
// regression these fixtures cover passes validation cleanly. owine/renovate-config#108
// fixed a phantom-dep bug that had been shipping to every consumer, and nothing
// in CI could have caught it.
//
// HOW IT RUNS WITHOUT A TOOLCHAIN: the validate workflow already runs inside
// ghcr.io/renovatebot/renovate, which ships Renovate's compiled dist. This
// imports the real extractor and the real auto-replacer from it, so the
// assertions are against the same engine Mend-hosted runs — not a
// reimplementation of the regex semantics. No package.json, no lockfile, no
// dependency for Renovate to track.
//
// Locally:  npm i renovate && RENOVATE_DIST=./node_modules/renovate/dist node test/custom-managers.mjs

import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIST = process.env.RENOVATE_DIST ?? '/usr/local/renovate/dist';
// fileURLToPath, not URL.pathname: the latter stays percent-encoded, so a
// checkout path containing a space would not resolve the fixtures.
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

const { extractPackageFile } = await load('modules/manager/custom/regex/index.js');
const { doAutoReplace } = await load('workers/repository/update/branch/auto-replace.js');
const { GlobalConfig } = await load('config/global.js');
// The function Renovate's extract worker itself uses to pick a manager's files.
// NOT util/string-match's matchRegexOrGlobList: that one honours `!` negation,
// getMatchingFiles does not (it ORs each pattern through matchRegexOrGlob), so
// a check built on it would pass a negated pattern Renovate ignores.
const { getMatchingFiles } = await load('workers/repository/extract/file-match.js');
const { init } = await load('logger/index.js');
await init(); // otherwise every Renovate log line is swallowed with a warning

// doAutoReplace writes through writeLocalFile, so it needs a real localDir.
const workspace = mkdtempSync(join(tmpdir(), 'renovate-fixtures-'));
GlobalConfig.set({ localDir: workspace });
// on('exit') rather than a finally: the early-exit paths above and below would
// otherwise leave a copy of every rewritten fixture behind on each run.
process.on('exit', () => rmSync(workspace, { recursive: true, force: true }));

// ---------------------------------------------------------------------------
// Manager selection
//
// Picked by index, then ASSERTED by a distinguishing substring. Reordering the
// customManagers array is a legitimate edit, but it must not silently retarget
// these tests at the wrong manager.
// ---------------------------------------------------------------------------
const customManagersOf = (file) => JSON.parse(readFileSync(join(HERE, '..', file), 'utf8')).customManagers ?? [];

const managers = {
  annotation: { file: 'default.json', index: 0, marker: 'Bump version literals in GitHub Actions workflows' },
  runners: { file: 'default.json', index: 1, marker: 'Make runner labels visible where they are NOT a literal' },
  arbitre: { file: 'default.json', index: 2, marker: 'Track the PyPI `uvx arbitre@X.Y.Z` strings' },
  uvPython: { file: 'python.json', index: 0, marker: 'Track `uv python install' },
  pythonVersionFile: { file: 'python.json', index: 1, marker: 'Track `.python-version`' },
  mcpJson: { file: 'renovate.json', index: 0, marker: 'Track the npm versions pinned in `.mcp.json`' },
};

for (const [name, m] of Object.entries(managers)) {
  const cm = customManagersOf(m.file)[m.index];
  if (!cm?.description?.includes(m.marker)) {
    console.error(
      `\n${m.file} customManagers[${m.index}] is not the '${name}' manager any more.\n` +
        `  expected its description to contain: ${m.marker}\n` +
        `  got: ${cm?.description?.slice(0, 80) ?? '(missing)'}…\n\n` +
        `If you reordered the array on purpose, update the index in this file.\n`,
    );
    process.exit(2);
  }
  m.config = cm;
}

// ---------------------------------------------------------------------------
// Cases
//
// `expect` is the FULL extracted dep list, in order. Exactness is the point: a
// phantom dep is an EXTRA entry, so a test that only checked "the lanes are
// present" would have passed throughout the #108 bug.
// ---------------------------------------------------------------------------
const NODE = (depName, currentValue) => ({
  depName,
  packageName: 'node',
  currentValue,
  datasource: 'node-version',
});
const RUNNER = (depName, currentValue) => ({ depName, currentValue, datasource: 'github-runners' });
const PYTHON = (currentValue) => ({ depName: 'python', currentValue, datasource: 'python-version', versioning: 'npm' });
const ARBITRE = (currentValue) => ({ depName: 'arbitre', currentValue, datasource: 'pypi', versioning: 'pep440' });
const NPM = (depName, currentValue) => ({ depName, currentValue, datasource: 'npm', versioning: 'npm' });

const cases = [
  {
    manager: 'annotation',
    fixture: 'annotation-trailing-matrix.yml',
    why: 'trailing-comment lanes extract once each — no phantom from the next line',
    expect: [NODE('node-lts-22', '22.23.2'), NODE('node-lts-24', '24.21.0')],
    replace: { depName: 'node-lts-22', newValue: '22.24.0', from: "- '22.23.2' #", to: "- '22.24.0' #" },
  },
  {
    manager: 'annotation',
    fixture: 'annotation-trailing-matrix-reversed.yml',
    why: 'the phantom is absent even when lane order would let it resolve',
    expect: [NODE('node-lts-24', '24.21.0'), NODE('node-lts-22', '22.23.2')],
  },
  {
    manager: 'annotation',
    fixture: 'annotation-leading-env.yml',
    why: 'leading-comment style still extracts, and still rewrites',
    expect: [{ depName: 'node', currentValue: '24.21.0', datasource: 'node-version', versioning: 'node' }],
    replace: { depName: 'node', newValue: '26.0.0', from: 'NODE_VERSION: "24.21.0"', to: 'NODE_VERSION: "26.0.0"' },
  },
  {
    manager: 'annotation',
    fixture: 'annotation-leading-trivy.yml',
    why: 'the anchor consumes a newline into replaceString; auto-replace must still touch only the value line',
    expect: [{ depName: 'aquasecurity/trivy', currentValue: '0.74.0', datasource: 'github-releases' }],
    replace: { depName: 'aquasecurity/trivy', newValue: '0.75.0', from: 'version: v0.74.0', to: 'version: v0.75.0' },
  },
  {
    manager: 'annotation',
    fixture: 'annotation-value-above-leading-comment.yml',
    why: "PR #4's guard: an unannotated literal above an annotation must not bind to it (`[ \\t]`, never `\\s`)",
    expect: [{ depName: 'node', currentValue: '24.21.0', datasource: 'node-version', versioning: 'node' }],
  },
  {
    manager: 'annotation',
    fixture: 'annotation-leading-line-1.yml',
    why: 'the `^` alternative reaches an annotation on line 1, which `\\n` cannot',
    expect: [{ depName: 'node', currentValue: '24.21.0', datasource: 'node-version', versioning: 'node' }],
  },
  {
    manager: 'runners',
    fixture: 'runner-matrix-include.yml',
    why: 'matrix.include[] runners are visible, arm lane included',
    expect: [RUNNER('ubuntu', '26.04'), RUNNER('ubuntu', '26.04-arm')],
  },
  {
    manager: 'runners',
    fixture: 'runner-workflow-call-default.yml',
    why: 'a workflow_call input default is reached, and neither the description: sample nor the sibling input leaks',
    expect: [RUNNER('ubuntu', '26.04')],
  },
  {
    manager: 'runners',
    fixture: 'runner-input-without-default.yml',
    why: 'a runner input with no default must not steal the sibling input\'s default (the bare-key stop)',
    expect: [],
  },
  {
    manager: 'runners',
    fixture: 'runner-json-in-run.yml',
    why: 'JSON-in-run: runners are reached and the closing quote terminates the value',
    expect: [RUNNER('ubuntu', '26.04'), RUNNER('ubuntu', '26.04-arm')],
  },
  {
    manager: 'runners',
    fixture: 'runner-suffixed.yml',
    why: 'currentValue keeps the whole remainder — -arm/-large/-intel are distinct versions, not decoration',
    expect: [
      RUNNER('ubuntu', '26.04-arm'),
      RUNNER('macos', '15-large'),
      RUNNER('macos', '15-intel'),
      RUNNER('windows', '2025'),
    ],
    replace: { depName: 'macos', newValue: '16-large', from: 'runner: macos-15-large', to: 'runner: macos-16-large' },
  },
  {
    manager: 'arbitre',
    fixture: 'arbitre-local-run.md',
    packageFile: 'CONTRIBUTING.md',
    why: 'uvx with and without arguments and an inline-backtick string extract; the Action ref (by SHA or bare version), a `@v` tag and a longer package name do not',
    expect: [ARBITRE('3.2.0'), ARBITRE('3.2.0'), ARBITRE('3.2.0')],
    replace: { depIndex: 0, newValue: '3.2.1', from: 'uvx arbitre@3.2.0 --profile correctness                   # GitHub', to: 'uvx arbitre@3.2.1 --profile correctness                   # GitHub' },
  },
  {
    manager: 'arbitre',
    fixture: 'arbitre-local-run.md',
    packageFile: 'CONTRIBUTING.md',
    why: 'the inline-backtick string is rewritten inside its backticks, and the actionlint 1.7.12 beside it is left alone',
    expect: [ARBITRE('3.2.0'), ARBITRE('3.2.0'), ARBITRE('3.2.0')],
    replace: { depIndex: 2, newValue: '3.2.1', from: '`uvx arbitre@3.2.0 --profile correctness` (not brew\'s actionlint 1.7.12)', to: '`uvx arbitre@3.2.1 --profile correctness` (not brew\'s actionlint 1.7.12)' },
  },
  {
    manager: 'arbitre',
    fixture: 'arbitre-workflow-hint.yml',
    why: 'a hint inside a single-quoted ${{ }} literal extracts once; the `uses:` line beside it stays the github-actions manager\'s',
    expect: [ARBITRE('3.2.0')],
    replace: { depIndex: 0, newValue: '3.2.1', from: "Test locally: `uvx arbitre@3.2.0 --profile correctness`' || '' }}", to: "Test locally: `uvx arbitre@3.2.1 --profile correctness`' || '' }}" },
  },
  {
    manager: 'uvPython',
    fixture: 'uv-python-install.yml',
    why: 'one bare X.Y or X.Y.Z is tracked; lists, 3.14t, rc, cpython@, matrix and specifiers are not',
    expect: [PYTHON('3.14'), PYTHON('3.14.8'), PYTHON('3.13'), PYTHON('3.12')],
    replace: { depIndex: 0, newValue: '3.15', from: 'run: uv python install 3.14', to: 'run: uv python install 3.15' },
  },
  {
    manager: 'uvPython',
    fixture: 'uv-python-install.yml',
    why: 'a quoted triple is rewritten as a triple, inside its quotes',
    expect: [PYTHON('3.14'), PYTHON('3.14.8'), PYTHON('3.13'), PYTHON('3.12')],
    replace: { depIndex: 1, newValue: '3.15.0', from: 'install "3.14.8"', to: 'install "3.15.0"' },
  },
  {
    manager: 'uvPython',
    fixture: 'uv-python-install.yml',
    why: 'a chained `&& uv sync` survives the rewrite (the terminator is consumed, not lost)',
    expect: [PYTHON('3.14'), PYTHON('3.14.8'), PYTHON('3.13'), PYTHON('3.12')],
    replace: { depIndex: 2, newValue: '3.15', from: 'install --default 3.13 && uv sync', to: 'install --default 3.15 && uv sync' },
  },
  // `.python-version`: inline content, because the regex reads the FIRST line
  // only and each edge case needs its own file. packageFile is the real name.
  ...[
    ['3.15.2\n', [PYTHON('3.15.2')], 'youth-activity-scheduler: an exact triple', { newValue: '3.15.3', from: '3.15.2', to: '3.15.3' }],
    ['3.15\n', [PYTHON('3.15')], 'owine-site: a two-part X.Y is tracked and rewritten as X.Y', { newValue: '3.16', from: '3.15', to: '3.16' }],
    ['3.15.2', [PYTHON('3.15.2')], 'no trailing newline'],
    ['3.15.2\r\n', [PYTHON('3.15.2')], 'CRLF line ending', { newValue: '3.15.3', from: '3.15.2', to: '3.15.3' }],
    ['3.15.2 \n', [PYTHON('3.15.2')], 'trailing blank'],
    ['3.15.2\n3.14.8\n', [PYTHON('3.15.2')], 'pyenv multi-version file: only the first (default) line is tracked', { newValue: '3.15.3', from: '3.15.2', to: '3.15.3' }],
    ['3.14t\n', [], 'free-threaded is left alone'],
    ['3.15.0rc1\n', [], 'a pre-release is left alone'],
    ['pypy3.10\n', [], 'an implementation-prefixed version is left alone'],
    ['cpython@3.15\n', [], 'a uv request string is left alone'],
    ['system\n', [], '`system` is left alone'],
    ['3\n', [], 'a bare major is left alone'],
  ].map(([content, expect, why, replace]) => ({
    manager: 'pythonVersionFile',
    fixture: `.python-version ${JSON.stringify(content)}`,
    content,
    packageFile: '.python-version',
    why,
    expect,
    ...(replace ? { replace: { depIndex: 0, ...replace } } : {}),
  })),
  {
    manager: 'mcpJson',
    fixture: 'mcp-npx-pins.json',
    packageFile: '.mcp.json',
    why: 'scoped, unscoped and prerelease X.Y.Z pins extract; unpinned, dist-tag, range, build metadata and a URL do not',
    expect: [
      NPM('@renovate-config-debugger/cli', '0.5.2'),
      NPM('some-mcp-server', '1.4.0'),
      NPM('@example/beta-mcp', '2.0.0-rc.1'),
    ],
    replace: { depIndex: 0, newValue: '0.6.0', from: '"@renovate-config-debugger/cli@0.5.2"', to: '"@renovate-config-debugger/cli@0.6.0"' },
  },
  {
    manager: 'mcpJson',
    fixture: 'mcp-npx-pins.json',
    packageFile: '.mcp.json',
    why: 'an unscoped pin is rewritten inside its quotes',
    expect: [
      NPM('@renovate-config-debugger/cli', '0.5.2'),
      NPM('some-mcp-server', '1.4.0'),
      NPM('@example/beta-mcp', '2.0.0-rc.1'),
    ],
    replace: { depIndex: 1, newValue: '1.5.0', from: '"some-mcp-server@1.4.0"', to: '"some-mcp-server@1.5.0"' },
  },
];

// ---------------------------------------------------------------------------
const FIELDS = ['depName', 'packageName', 'currentValue', 'datasource', 'versioning'];
const normalise = (dep) =>
  Object.fromEntries(FIELDS.filter((f) => dep[f] !== undefined).map((f) => [f, dep[f]]));

const failures = [];
const fail = (name, msg) => failures.push(`${name}\n    ${msg.replace(/\n/g, '\n    ')}`);

// packageFile is synthetic: the fixtures live outside .github/workflows so that
// GitHub does not try to run them and this repo's own Renovate does not extract
// them. managerFilePatterns is therefore asserted separately, below.
// A case may name its own (e.g. a markdown file for the arbitre manager).
const PACKAGE_FILE = '.github/workflows/ci.yml';

for (const c of cases) {
  const name = `${c.fixture} — ${c.why}`;
  const config = managers[c.manager].config;
  const content = c.content ?? readFileSync(join(HERE, 'fixtures', c.fixture), 'utf8');
  const packageFile = c.packageFile ?? PACKAGE_FILE;

  const deps = extractPackageFile(content, packageFile, config)?.deps ?? [];
  const got = deps.map(normalise);
  if (JSON.stringify(got) !== JSON.stringify(c.expect)) {
    fail(name, `extracted ${got.length} dep(s), expected ${c.expect.length}\n` +
      `expected: ${JSON.stringify(c.expect, null, 2)}\n` +
      `got:      ${JSON.stringify(got, null, 2)}`);
    continue;
  }

  if (!c.replace) {
    console.log(`  ok  ${name}`);
    continue;
  }

  const depIndex = c.replace.depIndex ?? deps.findIndex((d) => d.depName === c.replace.depName);
  const target = join(workspace, packageFile);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);

  const upgrade = {
    ...config,
    ...deps[depIndex],
    manager: 'regex', // the custom api is keyed WITHOUT the `custom.` prefix
    packageFile,
    depIndex,
    baseDeps: deps,
    newValue: c.replace.newValue,
  };

  let after;
  try {
    after = await doAutoReplace(upgrade, content, false, true);
  } catch (err) {
    fail(name, `auto-replace threw: ${err.message}`);
    continue;
  }

  // Walk the LONGER of the two: mapping over `after` alone would make a
  // truncating rewrite invisible — drop every line after the target and
  // `changed.length === 1` still holds, which is the one thing this asserts.
  const before = content.split('\n');
  const afterLines = after.split('\n');
  const changed = Array.from({ length: Math.max(before.length, afterLines.length) }, (_, i) => [
    before[i],
    afterLines[i],
  ]).filter(([b, a]) => b !== a);

  if (changed.length !== 1) {
    fail(name, `auto-replace changed ${changed.length} line(s), expected exactly 1\n` +
      changed.map(([b, a]) => `- ${b ?? '(end of file)'}\n+ ${a ?? '(line removed)'}`).join('\n'));
  } else if (
    !changed[0][0].includes(c.replace.from) ||
    // EXACT: the line after must be the line before with `from` swapped for
    // `to`, and nothing else. Substring checks alone pass a rewrite that
    // appends the new value beside the old one, or that truncates the line
    // to just the new value (both found by Sourcery on #208).
    changed[0][1] !== changed[0][0].replace(c.replace.from, c.replace.to)
  ) {
    fail(name, `auto-replace rewrote the wrong line\n` +
      `expected: ${c.replace.from} -> ${c.replace.to}\n` +
      `got:      ${changed[0][0].trim()} -> ${changed[0][1].trim()}`);
  } else {
    console.log(`  ok  ${name} (+ auto-replace)`);
  }
}

// managerFilePatterns — the one thing the synthetic packageFile above bypasses.
// Per-manager additions on top of the shared workflow-only lists.
const extraPaths = {
  arbitre: {
    // Every file the fleet's local-run strings live in (2026-12-04).
    shouldMatch: ['CLAUDE.md', 'CONTRIBUTING.md', 'README.md', 'claude-terminal/README.md', '.github/LINTING.md'],
    // Dated plan/spec docs are history and must never be rewritten; the
    // HA add-on changelog and docs live beside a README but are not one.
    shouldNot: [
      'docs/superpowers/plans/x.md',
      'docs/superpowers/specs/2026-10-26-release-notes-template-design.md',
      'claude-terminal/CHANGELOG.md',
      'claude-terminal/DOCS.md',
      '.github/ISSUE_TEMPLATE/bug.md',
      'package.json',
    ],
  },
  pythonVersionFile: {
    // pyenv's own pattern: the file in any directory.
    base: false,
    shouldMatch: ['.python-version', 'frontend/.python-version'],
    shouldNot: ['.python-version.bak', 'python-version', 'x.python-version', '.python-versions', '.github/workflows/ci.yml'],
  },
  mcpJson: {
    // Claude Code reads project-scope servers from the root file only.
    // `base: false`: this manager reads no workflow, so the shared workflow
    // lists below do not apply to it.
    base: false,
    shouldMatch: ['.mcp.json'],
    shouldNot: ['sub/.mcp.json', 'mcp.json', '.mcp.json.bak', 'test/fixtures/mcp-npx-pins.json', '.github/workflows/ci.yml'],
  },
};
for (const [name, m] of Object.entries(managers)) {
  const label = `${name} managerFilePatterns`;
  const matches = (f) => getMatchingFiles({ manager: name, managerFilePatterns: m.config.managerFilePatterns }, [f]).length === 1;
  const base = extraPaths[name]?.base !== false;
  const shouldMatch = [...(base ? ['.github/workflows/ci.yml', '.github/workflows/release.yaml'] : []), ...(extraPaths[name]?.shouldMatch ?? [])];
  const shouldNot = [...(base ? ['.github/actions/setup/action.yml', '.github/workflows/nested/ci.yml', 'docs/ci.yml'] : []), ...(extraPaths[name]?.shouldNot ?? [])];
  const wrong = [
    ...shouldMatch.filter((f) => !matches(f)).map((f) => `should match but does not: ${f}`),
    ...shouldNot.filter((f) => matches(f)).map((f) => `should NOT match but does: ${f}`),
  ];
  if (wrong.length) fail(label, wrong.join('\n'));
  else console.log(`  ok  ${label}`);
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n`);
  for (const f of failures) console.error(`  FAIL ${f}\n`);
  console.error(
    'These are BEHAVIOR failures. `renovate-config-validator` will still pass on\n' +
      'this config — that is exactly why these fixtures exist. If the change was\n' +
      'deliberate, update the expectation and say why in the commit message.\n',
  );
  process.exit(1);
}
console.log(`\n${cases.length + Object.keys(managers).length} checks passed against Renovate at ${DIST}`);
