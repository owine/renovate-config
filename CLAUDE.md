# CLAUDE.md

This repo is the fleet's shared config hub for two tools:

- **Renovate presets** (`*.json`), consumed as `github>owine/renovate-config` /
  `github>owine/renovate-config:<preset>`.
- **The release-drafter base config**, consumed by eleven repos as
  `_extends: owine/renovate-config:/release-drafter.yml` (release-drafter v7
  pins) or `:/release-drafter-v8.yml` (v8 pins). The two files differ only in
  the entry templates while the fleet moves to v8 (README, Moving a repo to
  v8); `test/release-drafter-v8.mjs` holds them together.

It also hosts one reusable workflow, `.github/workflows/apk-arch-rerun.yml`,
which the six `:alpine` consumers call on a cron, digest-pinned by Renovate
(README, Consumer notes, apk architecture lag).

It is also where the fleet's zizmor convention lives (README, zizmor:
GitHub Actions security lint): the canonical `.github/workflows/zizmor.yml`
(this repo runs it), the required-check rules (`zizmor` required in each
repo's main ruleset, never path-filtered, Dependabot alerts on first), how to
ignore a finding, and the standing
`ref-version-mismatch` exception for `apk-arch-rerun` callers. Per-repo
adoption prompts point there, so keep it the single copy. The convention
sets no `version:` input: the Action's digest pins the CLI through its
in-tree lockfiles, and an explicit version would let Renovate bump the CLI
ahead of an Action that can install it.

`README.md` is the human reference for both: Usage, Presets, Tests, Commit
types & release notes, Releases: release-drafter (with the per-shape canonical
workflows and the Onboarding a repo checklist). This file covers what an agent
needs before changing anything: what is live, and what else breaks.

## Tests

No `package.json`, by design. Tests import the Renovate dist inside the CI
container (`.github/workflows/validate.yml`). Locally:

```sh
npm i renovate && RENOVATE_DIST=./node_modules/renovate/dist node test/<name>.mjs
```

Exit `1` is a behavior regression. Exit `2` means the test couldn't bind to
what it checks, not a config bug: the Renovate dist moved (an image bump) or
`RENOVATE_DIST` points at the wrong install, or, in `custom-managers.mjs`,
the `customManagers` array was reordered. The message says which. Run every
`test/*.mjs` that touches what you changed, plus the validator over every
preset; with no arguments it checks only `renovate.json`:

```sh
renovate-config-validator --strict renovate.json default.json automerge.json \
  node.json python.json go.json docker.json mcp.json alpine.json home-assistant.json
```

`.mcp.json` registers `rcd` (secustor/renovate-config-debugger), a debugging
aid, not a test. Its `simulate`/`compare_simulations` answer which rules
match a dependency and what an edit changes for it. Feed it the output of
`scripts/rcd-flatten.mjs <consumer>/renovate.json` (or a preset list such as
`default,automerge,<the preset you edited>`): it resolves this repo's presets
from the checkout, your edit included, with Renovate's own merge, because a
`github>` extends is fetched from `main`, unauthenticated, and hits GitHub's
403 rate limit within a few runs. It is a debugging helper, not a
fleet-copied step, so it has no test. Since 0.12.0 `simulate_group` also
predicts branches for the updates you give it: names, splits by major, and the
PR title, including the commit type a mixed branch takes. It does not simulate
soak timing or say whether a grouped branch as a whole would automerge, and it
bundles its own Renovate version, not the CI image's. Those stay with
`test/*.mjs`, which remain the proof for the rest too. Renovate bumps
its pin through `renovate.json`'s `.mcp.json` manager.

rcd's minor and patch bumps automerge, on Mondays, because `test/rcd-smoke.mjs`
runs the pinned version first (and `rcd-flatten.mjs` with it). Keep that step
inside the required `renovate-config-validator` job: GitHub's auto-merge ignores
checks that aren't required. rcd majors and any other `.mcp.json` server wait
for review; to automerge another server, give it a test like this one first.

## Everything here is live on merge

Consumers resolve presets, `release-drafter.yml` and `release-drafter-v8.yml`
from the default branch, unpinned. A merge to `main` changes every consumer's
next Renovate run and next draft. There is no staging. `apk-arch-rerun.yml` is the exception: each
caller pins it by digest (`@<sha> # main`), and a merge reaches a consumer
only when its automerged `ci:` digest bump lands, on the consumer's next
Mon/Wed/Fri run after `main` moves (no soak: `default.json` exempts this
repo's own workflow digests; tick it in the consumer's dashboard to land it
sooner). Callers move at their own pace, so a change must keep working with the
inputs older callers pass.
Prove a change first: Renovate changes with a dry-run fixture,
release-drafter changes with a `dry-run: true` replay in one consumer
(README, Onboarding a repo, Phase A step c), `apk-arch-rerun.yml` changes with
`test/apk-arch-rerun.mjs` plus a `dry-run: true` dispatch in one consumer.

## Release-drafter: what couples to what

Changing `release-drafter.yml` or `release-drafter-v8.yml` (or a consumer's
copy of the workflow) can break five things outside this file. Check each.

1. **Renovate commit types ↔ categories.** Presets decide a Renovate PR's
   title type (`deps:`, `fix:`, `ci:`, `chore:`); categories key off that type.
   `test/release-drafter.mjs` asserts the mapping and `test/commit-types.mjs`
   that no branch mixes a hidden type with `deps:`. Adding a type to a preset
   fails the first test until a category decides where it goes.

2. **The HA add-ons parse the release body into `CHANGELOG.md`.**
   claude-terminal-home-assistant `publish.yml`, ha-hetrixtools-agent
   `build.yaml` and ha-t3rminal `publish.yml`, job `promote`. They read the body from `$GITHUB_EVENT_PATH`
   (not `env`: one env string caps at 128 KiB), demote every heading one level,
   and turn PR references into links. Any new markup in the body (headings,
   `<details>`, footers, a different PR-number format) reaches Home Assistant's
   changelog view. Update all three `promote` jobs, backward compatible, **before**
   the shared config changes. claude-terminal is canonical; the other two
   port it.

3. **Consumer overrides are shallow.** `_extends` merges top-level keys; a key
   the consumer sets replaces the base's. Consumers set only `tag-prefix`,
   `tag-template`, `name-template` (hetrixtools: `hetrixtools-agent-v`; the two
   MCPs: bare `X.Y.Z`) and, per the template design, `footer`. Never override a
   list key (`categories`, `replacers`, `group-changes`) in a consumer: it
   replaces the whole shared list.

4. **The consumer workflow is eleven copies.** Each repo's
   `.github/workflows/release-drafter.yml` pins
   `release-drafter/release-drafter@d1a19e60e81a7e650d00a7de9277f87e439117ea # v7.11.0`
   until its v8 bump, runs with `GITHUB_TOKEN`, and must never set
   `publish: true`: a release published by `GITHUB_TOKEN` fires no
   `release: published` workflows, so nothing would ship. A human publishes drafts. A step added to the workflow
   (e.g. the summary step) is a change in eleven repos; its canonical source lives
   here under `scripts/` with a test.

5. **The pin and the `_extends` file move together.** release-drafter v8
   exits 1 on v7's template variables (`$TITLE`, `$NUMBERS`), and v7 knows
   none of v8's. A consumer's v8 bump PR must also repoint its `_extends` to
   `release-drafter-v8.yml` in the same commit; never merge Renovate's v8 PR
   as it opens. Any other edit to the shared config goes into BOTH files
   until the last consumer has moved (the test fails otherwise).

## Release shapes and their invariants

README, Releases: release-drafter, links one canonical workflow per shape.
The non-obvious rules each one carries:

- **npm libraries** (unifi-protect-mcp canonical, unifi-network-mcp): the
  committed `package.json` version is `0.0.0-development`; the build runs
  `npm version "$TAG" --no-git-tag-version`. Keep the workflow filename
  `release.yml`: npm trusted publishing is bound to it.
- **HA add-ons** (claude-terminal canonical, hetrixtools, ha-t3rminal): `promote` commits
  `config.yaml` + `CHANGELOG.md` in one signed `createCommitOnBranch` commit,
  only after the multi-arch manifest exists, forward-only.
- **Docker, retagged** (doc-scanner canonical, house-manager, trip-tracker,
  youth-activity-scheduler, labelprint): `release.yml` retags main's existing
  `sha-<long>` digest, never rebuilds; floating tags move forward-only;
  `ci-pass` must keep the publish job in its `needs`; nothing inside the image
  may claim a semver (it reports the commit SHA).
- **Docker, rebuilt** (nut-cgi): built from the tagged commit; its image tags
  keep the `v`. Kept on purpose: downstream pins it by version + digest, so
  its non-forward-only `latest` is harmless. (MLB-Deferred-Contract-Calculator
  left this shape, and release-drafter, when its #314 moved it to a Cloudflare
  Worker; labelprint replaced it, and ha-t3rminal makes eleven.)

Downstream, owine/docker-piwine pins every first-party image as
`X.Y.Z@sha256:…` (nut-cgi `vX.Y.Z@…`).

## Verifying a release-drafter change in a consumer

```sh
gh release list -R owine/<repo> -L 3                     # one draft, newest
gh release view <draft-tag> -R owine/<repo> --json body -q .body
gh run view <id> -R owine/<repo> --log | grep -E 'Config fetched|Found .* merged|RESOLVED_VERSION:'
```

The run log must show `Config fetched from "owine/renovate-config/release-drafter.yml"`.

A single dispatch proves nothing for a step that writes the release (the
summary step). A write that loses the draft's tag looks fine on run one, and
run two then opens a second draft (summary v1 on nut-cgi). Run release-drafter
twice in a row (`gh workflow run release-drafter.yml -R owine/<repo>`, wait,
again). `gh release list` must then show exactly one draft, and its tag must
carry the repo's prefix (`v…`; hetrixtools `hetrixtools-agent-v…`; the MCPs
bare `X.Y.Z`), never `untagged-…`.

A draft reading `_No user-facing changes._` is correct when only hidden types
merged; don't publish it.

## Design history

- Migration from release-please and the image-repo release shapes:
  README, Releases: release-drafter.
- Template polish (emoji headings, grouping, summary line, install footers):
  `docs/superpowers/specs/2026-10-26-release-notes-template-design.md`.
