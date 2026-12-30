# renovate-config

Shared [Renovate](https://docs.renovatebot.com/) presets for `owine/*` repositories. Supply-chain hardened defaults: pin everything, soak releases, fast-track CVE fixes.

## Usage

In any repo's `renovate.json`:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": [
    "github>owine/renovate-config",
    "github>owine/renovate-config:automerge",
    "github>owine/renovate-config:node",
    "github>owine/renovate-config:python",
    "github>owine/renovate-config:go",
    "github>owine/renovate-config:docker",
    "github>owine/renovate-config:mcp",
    "github>owine/renovate-config:alpine"
  ]
}
```

Only extend the ecosystem presets a repo actually uses. Extend `:mcp` *after* `:node`, and `:alpine` / `:home-assistant` last — after `:automerge`, `:docker`, and every other ecosystem preset.

## Presets

| File | Purpose |
|------|---------|
| `default.json` | Baseline. Pinned ranges, 3-day soak, OSV alerts, GH Action digests, lockfile maintenance, pre-commit hook updates, Mon/Wed/Fri schedule (`America/Chicago`). Majors separated into their own PRs and held for manual review. `rebaseWhen: auto` — Renovate rebases stale PRs only when safe (no manual edits, no conflicts); use the PR checkbox to force a rebase otherwise. Two `customManagers` for `.github/workflows/*.yml`: `# renovate: datasource=X depName=Y` annotations, and **non-literal runner labels** (`matrix.include[].runner`, `workflow_call` input defaults, JSON-in-`run:`) — see Consumer notes. A third tracks the **`npx @kjanat/actionlint@X.Y.Z` local-run strings** (npm datasource) in root markdown, any `README.md`, `.github/*.md` and workflow files (deliberately no catch-all `*.md`, so dated plan/spec docs are never rewritten), and an `actionlint` group keeps them on one `ci:` branch with the `kjanat/actionlint` Action, so the docs always name the version CI runs. |
| `automerge.json` | Group all non-major updates into one scheduled PR (Mon/Wed/Fri), automerge once CI passes. CI plumbing (Actions + `.github/workflows` literals + actionlint's local-run strings) gets a **second** scheduled PR, `all non-major ci dependencies`, so a `ci:` bump can't take a runtime bump's release with it (see Commit types). `pin`/`pinDigest` are split onto a separate `pins` PR so they can run at any time — a `groupName` is a branch name and a branch gets one schedule, so bundling them would have held them to the Mon/Wed/Fri schedule. Skip if you want hand-review of every patch. |
| `node.json` | Node/TS ecosystem groupings (most are peer-dep/lockstep coupled; a few are explicitly churn reduction — each rule says which): React, TanStack, Radix (the unified `radix-ui` package **and** the legacy `@radix-ui/*` primitives, for migration coherence), Vite, Tailwind (`tailwindcss` + `@tailwindcss/*` only — **not** the third-party `tailwind-merge`/`tw-animate-css`), Vitest (the whole `@vitest/*` scope, incl. `@vitest/ui`) + testcontainers, Testing Library (the `@testing-library/react` + `@testing-library/dom` peer pair only), ESLint plugins, ESLint core (`eslint` + `@eslint/js`, deliberately a **separate** group from the plugins), Prisma, Auth.js, pg, Hono, Preact, Cloudflare Workers (wrangler/@cloudflare/miniflare, plus the npm `cf` CLI, which is coupled to wrangler via its generated `wrangler.config.ts` and scoped to npm because PyPI and mise also use the name `cf`), toolchain (node+pnpm, plus `@types/node` majors so they share the runtime's major PR). Plus Next.js (incl. `eslint-config-next`, which must stay ordered after `eslint plugins`), Playwright (**npm-scoped via `matchDatasources`** so it never reaches the PyPI package of the same name), react-hook-form, stylelint, tesseract.js, Sentry (the `getsentry/sentry-javascript` SDK monorepo **only**, matched by `matchSourceUrls` because the `@sentry/*` scope spans several release trains. The bundler plugins and `@sentry/cli` stay ungrouped). A trailing **pre-seeded** block covers ecosystems no repo uses yet (storybook, OpenTelemetry, AWS SDK, tRPC, drizzle, NestJS, Babel, SWC, jest, astro, nuxt, SvelteKit, expo, apollo, clerk, supabase) so the first adopter is grouped on day one. The AWS/OTel group names are ecosystem-suffixed (`aws-sdk-js`, `opentelemetry-js`) because a groupName is a branch name — sharing one with `python.json` would merge both ecosystems into a single cross-manager PR. |
| `python.json` | pep621 ecosystem groupings (mostly peer-dep/hard-pinned; `scientific-python` is churn reduction): FastAPI stack, Pydantic, SQLAlchemy stack, pytest, lint/types tooling, boto3+botocore (hard pin), PyTorch trio, LangChain, OpenTelemetry, Celery (`vine` is also an npm name — the `matchManagers` scope is load-bearing), plus pre-seeded Django, Hugging Face, and numpy/scipy/pandas. `sentry-sdk` is deliberately **not** grouped: it's a single package whose integration extras set only version floors (see the file's top-level description). Plus a `python runtime` group binding an exact-pinned `requires-python` (native pep621 manager, so Renovate regenerates `uv.lock` itself) to the `python` Docker base image, `.python-version`, and the CPython version a workflow passes to `uv python install` or `actions/setup-python`. CPython **minors** (`3.14` → `3.15`) are reviewed like majors; patches automerge. Every other `requires-python` shape (`>=3.10`, `~=3.14`, `==3.14.*`) is metadata and stays untracked. See Consumer notes. |
| `go.json` | Go (gomod). A `go toolchain` group binding the `golang` Docker image to go.mod's `go` and `toolchain` directives and setup-go's `go-version:` input, so CI and the image never build with different Go. Forces **`rangeStrategy: bump` on the `go` directive**: under the fleet's `pin` it never moves. Go **minors** (`1.27` → `1.28`) are reviewed like majors; patches automerge. Tracks **indirect** modules (Renovate skips them by default, and that's where the CVEs land), groups `golang.org/x/*` as `golang-x`, and runs `gomodTidy` + `gomodUpdateImportPaths` on every gomod update. Extend after `:automerge`, before `:docker`. See Consumer notes. |
| `docker.json` | Dockerfile base bundling, GH Actions setup/artifact/docker families, runtime-major flags. The `dockerfile bases` group **excludes the language-runtime images** (`node`/`pnpm`/`python`/`golang`, both bare and `docker.io/library/…` spellings) so they stay with their own runtime groups — see Consumer notes. Also puts a **`Debian release` notice** on the Dependency Dashboard when an image tag names a Debian release (`-trixie`) and a newer one is out; never a PR by itself (see Consumer notes, Debian images). |
| `mcp.json` | MCP server repos, i.e. **npm-published libraries**: isolate `@modelcontextprotocol/sdk` for manual review (no automerge); leave every `engines` range alone so library consumers keep a broad one; and commit **dev-only** updates (`devDependencies`, `packageManager`, `.nvmrc`) as `chore:`, so they stop cutting no-op patch releases. Non-major `devDependencies` get their own `all non-major dev dependencies` PR (automerge inherited from `automerge.json`), keeping `chore:` off the `deps:` bundle. Runtime `dependencies` and security fixes still release. See Commit types. Extend after `node.json`. |
| `alpine.json` | Alpine updates. apk pins (**built-in `apk` datasource**, extracted from `RUN apk add` by the dockerfile manager since Renovate 44.96.0): one `alpine packages` group, 0-day soak, runs any time, **automerges every non-major bump (patch/pin/digest/minor) together**, forces `rangeStrategy: replace` (without it every drifted pin goes silently dark), and switches off the **abandonment check** for apk (`abandonmentThreshold: null`: a stable Alpine line rebuilds only for security fixes, so a year without a build is normal). Gates **`node:*-alpine` image bumps** (minor/patch) to manual review. **Alpine line moves** come as one manually reviewed `alpine line` PR: `alpine:X.Y` minor bumps plus a customManager that gives every digest-pinned `image:X.Y.Z-alpineA.B@sha256:…` tag a second dep owning its suffix, which docker versioning never moves (the base-image patch line automerges). Carved out of `automerge.json`'s bundle **and** of `docker.json`'s `dockerfile bases` group — extend after both. **Requires a consumer-side `registryUrls`** naming the Alpine release line (see Consumer notes). |
| `home-assistant.json` | Home Assistant add-on repos. Pins the HA base image (`ghcr.io/home-assistant/base`) to a versioned tag + digest and gates its **minor bumps** to manual review (the tag *is* the Alpine line, so a bump means hand-editing the `branch=vX.Y` in the consumer's apk `registryUrls`); digest rebuilds automerge. Keeps the Debian base image (`ghcr.io/home-assistant/base-debian`) on its Debian release and moves it by date. Adds CalVer versioning for the `home-assistant/builder` action. Extend after `:automerge`/`:docker` (and `:alpine` if used). |

## Tests

`test/custom-managers.mjs` is a behavior gate for `default.json`'s three
`customManagers` and `python.json`'s `uv python install` and `.python-version`
managers, run by CI
before the validator. It matters because
`renovate-config-validator --strict` is a **schema** check: every regex bug this
repo has shipped — the phantom dep of #108, the cross-block bind of #4 — passed
validation cleanly.

It imports the real extractor and the real auto-replacer out of the Renovate
install already inside the CI container, so assertions run against the same
engine Mend-hosted does, and the repo needs no `package.json`, lockfile or
toolchain of its own. Fixtures under `test/fixtures/` are frozen copies of
shapes that exist in the fleet (the one-line `.python-version` cases are
inline); each says which invariant it guards and, where
the rewrite is non-obvious, the test also drives `doAutoReplace` and asserts
that exactly one line changed.

Locally:

```sh
npm i renovate && RENOVATE_DIST=./node_modules/renovate/dist node test/custom-managers.mjs
```

`test/python-runtime.mjs`, `test/go-runtime.mjs` and `test/commit-types.mjs`
use the same engine on the package-rule side. `python-runtime.mjs` checks
`python runtime` tracking, grouping, soak and review for every member (pin,
image, `.python-version`, workflow lines) through each consumer's real extends
order. `go-runtime.mjs` does the same for `go toolchain` (the `go` directive's
bump, image and go.mod on one branch at one version through the soak, Go-minor
review), plus indirect modules, `golang-x` and `postUpdateOptions`.
`commit-types.mjs` checks that no group mixes a hidden type (`ci:`, `chore:`)
with `deps:` (see Commit types & release notes below).

`test/dockerfile-arg-from.mjs` covers a Dockerfile base image held in a global
`ARG` and used as `FROM ${VAR}` (see Consumer notes). No preset rule exists for
it, because the dockerfile extractor resolves it to the same dep as a literal
`FROM`. The test pins that down. Each fixture image (`node` in both spellings,
`alpine`, `postgres`, `mariadb`, `redis`) has a literal twin, and every update
type must resolve to the twin's exact config through three consumer chains.
On top of that it asserts the rules by name: `toolchain-versions` with
`.nvmrc`/`engines`/`ARG PNPM_VERSION`, both `:alpine` gates, node versioning
and `pinDigests`. It drives `doAutoReplace` to check that only the ARG line
changes, including a pinDigest on a tag-only ARG and one ARG shared by two
`FROM`s. It also checks that the shapes listed as unsupported still behave
the way the README says.

`test/group-majors.mjs` checks the branch a group's **majors** land on, which
the group's name alone doesn't decide. `default.json` sets `separateMultipleMajor`
fleet-wide, so Renovate puts each update's own new major number in a grouped
branch's slug (`major-<N>-<group>`). A group whose members sit on different
major numbers then splits on every major: stylelint 17→18 and
stylelint-config-standard 40→41 opened as `major-18-stylelint` and
`major-41-stylelint`, and neither could land alone. Each coupled group carries
`separateMultipleMajor: false` instead. The test sends real-shaped majors
through Renovate's own `flattenUpdates` and asserts one branch per coupled
group. It also asserts that `toolchain-versions`, which pairs `@types/node`
with the runtime by major number, stays split, so the fix can't be moved into
`default.json`.

`test/abandonment.mjs` checks `alpine.json`'s abandonment opt-out the same
way: it resolves two consumer chains, runs the pre-lookup package-rule pass
and then Renovate's own `calculateAbandonment` on four apk pins last built more
than a year ago (the ones ha-hetrixtools-agent's dashboard flagged). None may
be flagged. A docker dep of the same age must still be flagged, with exactly
the threshold `default.json` alone resolves (`1 year` today), so no preset can
lower, raise or drop it for other datasources unnoticed.

`test/alpine-line.mjs` covers `alpine.json`'s `alpine line`. It extracts the
customManager's deps from a fixture (one per digest-pinned `-alpineA.B` tag, in
a `FROM` or global `ARG`, whole tag as value, nothing from floating, digest-less
or commented-out lines) and checks the manager's file patterns mirror the
built-in dockerfile manager's. It replays Renovate's lookup steps in order
(versionCompatibility split, `filterVersions`, the compatibility filter,
buckets, internal checks, `classifyRelease`) over real Docker Hub tag lists:
node moves only its line, postgres and redis move diagonally within their
major, and a same-line step is left to the native dep. It checks the group,
gate and soak filter through every `:alpine` consumer chain, built-ins
included (`workarounds:nodeDockerVersioning` would re-freeze node's suffix),
that a soaking member can't drop off the branch, that a consumer's local
name-keyed group needs the re-assertion, and that `doAutoReplace` rewrites
tag and digest on one line. The soak replay runs the lookup filter on the
config as it stands **before** update-type rules apply, as Renovate does. The
first version ran it on the typed config, so it passed while the live
`alpine:3.25.0` bump was being held back.

`test/debian-images.mjs` covers Debian-based images. For `base-debian` it
replays the lookup over GHCR's real tags: the date moves, the Debian release
never does, and a new year is a reviewed major. For `docker.json`'s
`Debian release` notice it checks the extraction, that a release is offered only
once it is out, and that every consumer chain keeps it behind dashboard
approval. Renovate's `debian` versioning reads today's date, so the test fixes
the clock. It also fails when Renovate's release calendar gains a name the
manager's list lacks: add the name to `docker.json`.

`test/merge-gates.mjs` covers who merges the groups that open before their soak
ends (`toolchain-versions`, `python runtime`, `go toolchain`). It starts from
Renovate's own option defaults, so GitHub-native auto-merge is really on unless
a rule turns it off. It asserts two invariants over every preset rule: no
`internalChecksFilter` on a `matchUpdateTypes` rule, where it is inert, and no
`internalChecksFilter: none` without `platformAutomerge: false` (or
`automerge: false`). Through real consumer chains, every member of each group
must skip the soak filter at lookup (pnpm excepted) and carry
`platformAutomerge: false`. With each member put first in turn, the generated
branch must never arm GitHub auto-merge. A control group must still arm it.
Every member, an `@types/node` major included, must also carry
`rebaseWhen: conflicted`. The generated branch,
run through Renovate's own reuse decision over a stubbed SCM, must be kept when
it is behind `main` and rebased on a conflict alone, and the control's branch
must still be rebased when behind. Finally it replays Node 26.14.0's real timeline (the image pushed a day after
the release) and 26.15.0's (the image re-pushed two days after it). It expects
one branch, with `stability-days` pending until the Node release and pnpm have
soaked, however recently Docker Hub re-pushed the image. It also pins which
member carries the soak: `.nvmrc` and `engines` do, the Dockerfile `node`
image is exempt, and a compose `node` image or a look-alike keeps it.

`test/release-drafter.mjs` closes the loop on the consumer side: it checks that
the shared `release-drafter.yml` shows every commit type the presets release
on and pre-excludes the hidden ones, and that a preset assigning a new type
fails until someone decides where it goes (see Releases: release-drafter
below). It also checks the `group-changes` rules against one real title per
Renovate shape (versioned, `dependency`-prefixed, apk, docker digest, group
branch), and that a `[security]` fix never groups. It parses the YAML with the
Renovate dist's own parser, and mirrors release-drafter's category matching
and grouping rather than installing release-drafter.

`test/release-drafter-v8.mjs` keeps `release-drafter-v8.yml` in step with
`release-drafter.yml` while consumers move to v8 (see Releases:
release-drafter, Moving a repo to v8 below). It parses both files with the
Renovate dist's parser and checks that every key except the entry templates
is identical, so the release-drafter tests above cover the v8 file too. It
also checks that the v8 `pr-template` is v7's `change-template` with each
variable renamed, and it mirrors v8's own template check, which exits 1 on
a removed variable.

`test/release-summary.mjs` is plain node with no dependencies. It runs
`scripts/release-summary.js` the way `actions/github-script` does, against a
mock octokit, and checks that it counts only the entries above the compare line
and writes only to a draft that has something to count.

`test/apk-arch-rerun.mjs` runs the step script of the reusable
`apk-arch-rerun.yml`, read out of the YAML with the Renovate dist's parser,
under bash with fake `gh` and `curl` on `PATH`. Its APKINDEX fixtures are
built the way Alpine builds them (a truncated signature tar, then the index
tar, each gzipped and concatenated). It checks that only an apk-index failure
below `max-attempts` is rerun, that a pin missing on any architecture blocks
the rerun and is named, that the Dockerfile's pins are read the way Docker
reads them, that the Alpine line is read from each PR head's Dockerfile (and a
default branch naming none, or two, exits 1), and that bad inputs exit 1
before any call is made. It also pins
the job's three permissions and that no step uses an action.

`test/rcd-smoke.mjs` is what lets Renovate automerge minor and patch bumps of
`rcd`, the config-debugger MCP server pinned in `.mcp.json`. Before running
anything it checks that npm's provenance names the upstream repo's release
workflow and matches the downloaded tarball, and that the package has no
dependencies or install scripts. Then it drives the server over MCP and compares
its answers with known ones: rule order, a config comparison, the commit type
of a mixed branch, a split by major. Finally it feeds it this repo's presets
through `scripts/rcd-flatten.mjs`. It needs the network, so CI runs it only when
the pin, the test or that script changed. Pass a version to try a release early:
`node test/rcd-smoke.mjs 0.27.0`. `test/merge-gates.mjs` checks the other half:
an rcd major, or any other `.mcp.json` server, still waits for review.

Exit codes: `0` pass, `1` a behavior regression, `2` the Renovate dist moved
(a layout problem, not a config one — likely an image bump).

## Commit types & release notes

These presets are tuned for consumer repos running [release-drafter](https://github.com/release-drafter/release-drafter) (see Releases: release-drafter below). It sorts each merged PR into the draft release by the Conventional Commit **type** of its title: `feat` → Features, minor; `fix` → Bug Fixes, patch; `deps` → Dependencies, patch; `chore`/`ci` → **hidden**. A hidden type doesn't block a release. It is pre-excluded, so it adds no line to the notes and nothing to the version bump. A draft with nothing user-facing reads `_No user-facing changes._` and isn't published.

**No dependency update is ever typed `feat:`.** A `feat:` commit — and therefore a minor version bump — means a feature someone here wrote. An upstream version number crossing a major line is not that, so majors ride the `deps:` patch baseline like everything else; what marks them out is their own PR, the 7-day soak, `automerge: false` and the `major-update`/`needs-review` labels.

Renovate ships built-in default `packageRules` that type every bump `chore:` (npm production deps `fix:`), and `packageRules` always beat top-level config — so a bare `semanticCommitType` is inert. In Dockerfile/Actions/apk repos every Renovate PR would then be pre-excluded, and **no dependency update would ever reach the release notes**. `default.json` reclaims the types via `packageRules`:

| Update | Commit type | release-drafter effect |
|--------|-------------|------------------------|
| patch / minor / pin / digest | `deps:` | patch → *Dependencies* section |
| major | `deps:` | patch → *Dependencies* section (plus `major-update`/`needs-review` labels) |
| GitHub Actions / workflow tooling | `ci:` | **hidden** (pre-excluded) |
| security (`vulnerabilityAlerts`) | `fix:` | patch → *Bug Fixes* section |
| lock file maintenance | `chore:` | **hidden** (pre-excluded) |
| dev-only, **`mcp.json` only**: `devDependencies`, `packageManager`, `.nvmrc` | `chore:` | **hidden** (pre-excluded) |

Rule precedence (last match wins) is: catch-all `*` → `deps` → lock file maintenance → `chore` → major (no type of its own; inherits `deps`) → github-actions + `.github/workflows/**` + the `actionlint` group → `ci` → (`mcp.json`) dev-only → `chore` → security `fix` (forced, so a CVE in an action or a dev dep still lands in Bug Fixes).

**Dev-only updates in libraries (`mcp.json`).** A library's consumers install its `dependencies`, never its `devDependencies`. Under release-please and the `deps:` baseline, though, every lefthook or `@types/node` bump cut a patch release anyway: 8 of the 9 Dependencies entries in owine/unifi-protect-mcp 2.15.0 were dev-only or toolchain, and each one was a no-op release for every `@latest` consumer. Under release-drafter the same bumps would pad the draft's Dependencies section and make a draft with nothing consumer-visible look worth publishing. `mcp.json` types them `chore:`. It is scoped to that preset on purpose. An app's dev tooling still produces a deployable artifact, so apps keep the `deps:` baseline and their single bundle. The toolchain group is split by what consumers can see:
- `packageManager` and `.nvmrc` are `chore:`. Corepack honors `packageManager` only in this repo's own root, never in a consumer's install.
- `engines` is consumer-visible, so it is never typed `chore:`. `mcp.json` disables every `engines` entry (the fleet's `pin` would otherwise narrow the range to one version). That also keeps an engines bump from ever sharing the `chore:` toolchain branch.
- A Dockerfile `FROM node` would be consumer-visible too. No MCP repo builds an image today; if one starts, split the image out of `toolchain-versions` first.

CI plumbing is hidden because it isn't observable to anyone consuming the published image, package or server — an `actions/checkout` bump shouldn't add a line to the notes, move the drafted version, or make a draft look worth publishing. That covers both the `github-actions` manager (`.github/workflows`, `.github/actions`, `workflow-templates/`, any `action.yml`) and the workflow version literals the custom regex manager extracts; the latter is matched by *path*, not by `matchManagers: ["custom.regex"]`, so a consumer repo's own custom managers aren't silenced along with it.

**A branch gets one commit type, and any hidden type beats `deps`.** Renovate types a grouped branch by the highest-priority type among its upgrades, from the fixed list `chore` < `ci` < `build` < `fix` < `feat`. `deps` isn't on that list, so one `ci:` **or `chore:`** upgrade retypes the whole branch, and every runtime bump on it drops out of the release notes. If nothing else user-facing merged, the draft reads `_No user-facing changes._` and the bump isn't released at all. That is how owine/unifi-protect-mcp #284 released `ws` 8.22.0 with no changelog entry, under release-please, which hid the same types. Every hidden type therefore gets its own branch, grouped with exactly the matchers that assign the type:
- `automerge.json` puts CI plumbing on `all non-major ci dependencies`, mirroring `default.json`'s `ci:` rules, the `actionlint` group included (without that twin, a markdown `@kjanat/actionlint` string would land on the `deps:` bundle and retype it `ci:`).
- `mcp.json` puts non-major `devDependencies` on `all non-major dev dependencies`, mirroring its own `chore:` rule and taking `automerge.json`'s bundle update types.

`test/commit-types.mjs` runs an app consumer, an MCP consumer and an `:alpine` consumer through the real rule chain, Renovate's built-in rules included (it exits 2 if it can't load them). It fails if either pair drifts, if a runtime and a dev bump in the same week share a branch, if a vulnerable dev dep stops landing as `fix:`, or if any group carries two types. Known exceptions it allows: `pins` (a pin changes no resolved version, so the type doesn't matter), and `toolchain-versions`. In the MCP libraries it already mixes `ci:` (annotated CI matrix lanes) with `chore:` (`.nvmrc`/`packageManager`), which is harmless because both are hidden. In an app it would only mix if a workflow Node literal is annotated (`# renovate: … depName=node-lts-NN packageName=node`) while the app also ships Node via `.nvmrc`/`packageManager`/Dockerfile. Use `node-version-file` there instead. `python runtime` is **not** an exception: it has workflow members (`uv python install X.Y`, setup-python's `python-version:`), so `python.json` types the whole group `deps:`, or one CI line would hide a CPython bump of the image behind `ci:`. The price is that a branch of *only* workflow lines (a one-time catch-up of stale lines) also gets a Dependencies line in the draft. `alpine line` is not one either, and it avoids that price: `alpine.json` scopes the `alpine` base-image rule to the dockerfile manager, so a workflow `container: alpine:X.Y` stays on the CI bundle (`ci:`) instead of joining the crossing. Inside the group it would retype the crossing `ci:`, and typing the group `deps:` would make a CI-only container bump release. Both `alpine line` rules still set `deps:` as a second guard.

## Releases: release-drafter

The fleet releases with [release-drafter](https://github.com/release-drafter/release-drafter) v7, moving to v8 one repo at a time (see [Moving a repo to v8](#moving-a-repo-to-v8)). It replaced release-please in the six repos that ran it, to drop the release-PR noise. There is no release PR: every push to `main` refreshes one **draft** GitHub Release, and a human publishes it when they want to release.

[`release-drafter.yml`](release-drafter.yml) at this repo's root is the shared base config, so its eleven consumers can't drift. Repos already on v8 read [`release-drafter-v8.yml`](release-drafter-v8.yml), which differs only in the entry templates. Every consumer's publish workflow runs on `release: published`, which fires when a human publishes the draft. What that run does depends on the repo's release shape. Each shape links one canonical workflow; the details live there, not here.

- **npm libraries**: [unifi-protect-mcp `release.yml`](https://github.com/owine/unifi-protect-mcp/blob/main/.github/workflows/release.yml). Also unifi-network-mcp. The committed `package.json` reads `0.0.0-development`; the build stamps the tag's version into it, then publishes to npm with provenance.
- **Home Assistant add-ons**: [claude-terminal-home-assistant `publish.yml`](https://github.com/owine/claude-terminal-home-assistant/blob/main/.github/workflows/publish.yml). Also ha-hetrixtools-agent and ha-t3rminal. Once the multi-arch image exists, the promote job commits the `config.yaml` version bump and the release body (prepended to `CHANGELOG.md`) to `main` in one signed `createCommitOnBranch` commit. Supervisor reads both from `main`, so HA never offers a version before its image or without its changelog.
- **Docker images, retagged**: [doc-scanner `release.yml`](https://github.com/owine/doc-scanner/blob/main/.github/workflows/release.yml). Also house-manager, trip-tracker, youth-activity-scheduler and labelprint. The release retags the `sha-<long>` image CI already pushed for that commit on `main` (or for its nearest built ancestor) as `X.Y.Z`, `X.Y`, `X` and `latest`. It never rebuilds. It is forward-only: `X.Y`, `X` and `latest` move only when this is the newest release in that series, so `latest` is always the newest release.
- **Docker images, rebuilt on release**: nut-cgi ([`build.yml`](https://github.com/owine/nut-cgi/blob/main/.github/workflows/build.yml): `vX.Y.Z`, `vX.Y`, `vX` and `latest`, promoted after test and scan). It builds the image from the tagged commit and does not move tags forward-only. MLB-Deferred-Contract-Calculator used this shape until its #314 moved it to a Cloudflare Worker (as mlb-contract-calculator) and removed its image and release-drafter.

The draft sorts merged PRs by the Conventional Commit type of the **PR title**. The fleet squash-merges only, so the PR title is the commit subject, and for a Renovate PR that subject is whatever `default.json`'s `semanticCommitType` rules produced. The mapping carries over from release-please:

| PR title type | Section | Version bump |
|---|---|---|
| any single-word type with `!` **in the title** (`feat!:`, `fix(api)!:`, `chore!:`) | 💥 Breaking Changes | major |
| `feat` | ✨ Features | minor |
| `fix` | 🐛 Bug Fixes | patch |
| `perf` | ⚡ Performance | patch |
| `revert` | ⏪ Reverts | patch |
| `deps` | 📦 Dependencies (repeat bumps share a line, collapsed past 5 lines) | patch |
| `chore`, `ci`, `docs`, `test`, `refactor`, `build`, `style` | hidden | none |
| anything else (unknown type, non-conventional title) | listed unsectioned at the top | patch |

`perf` and `revert` are shown in every repo, even where release-please used to hide `perf`. That is a deliberate harmonization. The type prefix is stripped from each line the way release-please did it: `fix(api): x` renders as `**api:** x`. `test/release-drafter.mjs` asserts this table against the types the presets assign.

**How it differs from release-please:**
- **A draft always exists.** If only hidden types merged since the last release, the draft reads `_No user-facing changes._` with a patch version, where release-please opened no PR. Don't publish that draft.
- **Lines link PRs (`#123`, or `#81, #85` for a grouped dependency), not commit SHAs.**
- **Only the title's `!` marks a breaking change.** release-drafter parses the PR title alone. A `BREAKING CHANGE:` footer in the PR body, which release-please read from the squash commit body, is ignored: `feat: x` with that footer drafts a minor, not a major. Put the `!` in the title.
- **Non-conventional titles show up.** release-please ignored them; release-drafter lists them unsectioned and bumps patch.
- **No `bump-minor-pre-major`.** In a `0.x` repo, a breaking change drafts `1.0.0`, where release-please may have drafted `0.(x+1).0`.

### What a draft looks like

````markdown
**1 bug fix · 3 dependency updates**

## 🐛 Bug Fixes

- **api:** handle an empty camera list (#88)

## 📦 Dependencies

- update dependency undici to v8.0.0 (#81, #85, #90)
- update curl apk package to v8.23.0-r0 (#84)
- update all non-major dependencies (#83, #89)

**Full changelog:** [v1.4.0...v1.4.1](https://github.com/owine/<repo>/compare/v1.4.0...v1.4.1)

### Use this release

```sh
docker pull ghcr.io/owine/<repo>:1.4.1
```
````

From the top:

- **Summary line**, written by each consumer's summary step (below), not by release-drafter.
- **Sections**, from the shared config. Renovate bumps of one dependency share a line: the `group-changes` rules match the raw PR title, the line takes the version of the newest merged PR, and it lists every PR number. `update dependency X to …`, `update X apk package to …`, `update X docker digest to …` and a group branch such as `update all non-major dependencies` each fold into one line. A `fix: … [security]` line is never grouped. One known split: Renovate titles a group branch `update tanstack to v5.104.1` when every member lands on one version and `update tanstack` otherwise, and the two shapes match different rules, so a draft can show one line of each. It's cosmetic. Merging them would mean one rule whose title drops the version from every grouped line. Past 5 lines (a group counts once), Dependencies collapses into a `<details>` block.
- **Compare link**, from the shared `template`. It needs a previous release, which onboarding guarantees. It 404s while the release is a draft, because the tag only exists once the release is published.
- **Footer**, from the consumer's own `.github/release-drafter.yml` (below).

The HA add-ons' `promote` job turns this body into `CHANGELOG.md`: it links every number in `(#81, #85)`, drops the `<details>`/`<summary>` lines and the compare line, and keeps the headings and the summary. Any new markup in the body has to be handled there first (see CLAUDE.md).

**Summary line.** Each consumer's `.github/workflows/release-drafter.yml` gives the release-drafter step `id: draft` and follows it with this step:

```yaml
      - id: draft
        uses: release-drafter/release-drafter@d1a19e60e81a7e650d00a7de9277f87e439117ea # v7.11.0
        with:
          commitish: main
      # Prepends the entry counts to the draft. A dry run leaves no id, so it
      # skips itself. Body and id arrive through env, never as an expression
      # inside script: (see the script header).
      - if: steps.draft.outputs.id != ''
        uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0
        env:
          BODY: ${{ steps.draft.outputs.body }}
          RELEASE_ID: ${{ steps.draft.outputs.id }}
        with:
          script: |
            // owine/renovate-config scripts/release-summary.js v2
            // …the rest of scripts/release-summary.js, verbatim
```

The `script:` is a verbatim copy of [`scripts/release-summary.js`](scripts/release-summary.js), marker comment included, so `grep -r 'release-summary.js v'` across the fleet shows which version each repo runs. The canonical copy lives here, covered by `test/release-summary.mjs`; bump the marker on every change and roll the copy out. The step counts the `- ` lines under each heading down to the `**Full changelog:**` line, so footer lines never count. It writes nothing when there is nothing to count, and nothing to a release that was published between the two steps. Its write sends the draft's own `tag_name` back (read from `getRelease`). A PATCH without it resets the draft's tag to `untagged-…`, release-drafter then finds no draft with its prefix, and every run adds another draft. v1 did exactly that on nut-cgi, so run v2 or later, and check any change to this step with two consecutive runs (CLAUDE.md, Verifying). release-drafter rewrites the body on every run, so the line never stacks. A sentence a human adds above it before publishing stays, since the step never touches a published release.

**Footer.** Each consumer sets `footer:` in its `.github/release-drafter.yml`: a "use this release" snippet for its own shape. The base sets no footer, so this overrides nothing shared. release-drafter appends it directly after the template, so the block starts with an empty line (truly empty, with no spaces past the block's indentation, or the YAML won't parse), then a `### Use this release` heading:

````yaml
_extends: owine/renovate-config:/release-drafter.yml
footer: |

  ### Use this release

  ```sh
  docker pull ghcr.io/owine/doc-scanner:$RESOLVED_VERSION
  ```
````

- **Docker images**: a `docker pull ghcr.io/owine/<image>:$RESOLVED_VERSION` block. nut-cgi pulls `:v$RESOLVED_VERSION`, since its image tags keep the `v`. trip-tracker's image is private, so its pull assumes a GHCR login.
- **npm MCPs**: a `json` MCP client config with `"args": ["-y", "@owine/<pkg>@$RESOLVED_VERSION"]` and only the required env (`*_HOST`, `*_API_KEY`), then one line linking the README for optional settings.
- **HA add-ons**: no footer. Home Assistant offers its own update.

### Moving a repo to v8

release-drafter v8 (released 2026-12-16) renamed the per-entry template variables, and it **fails the run** when `change-template` still uses an old one (`'change-template' uses variables removed from change-entry templates: $TITLE, $NUMBERS`), so no draft is written. v7 knows none of the new names. The fleet therefore carries two shared files while repos move one at a time: `release-drafter.yml` for v7 pins, `release-drafter-v8.yml` for v8 pins. They differ only in the entry templates (`change-template: '- $TITLE ($NUMBERS)'` becomes `pr-template: '- $CHANGE_TITLE ($PR_NUMBERS)'`). `test/release-drafter-v8.mjs` fails CI if anything else drifts, so make every other edit in both files.

Proof, before the v8 file was added: v7 reading `release-drafter.yml` and v8 reading `release-drafter-v8.yml` rendered byte-identical drafts (body, tag, name, version) for all ten consumers' current drafts, and for past-release replays covering every section, scoped titles, grouped and collapsed dependency lines, and all three tag shapes. The action's inputs and outputs didn't change, so the summary step and the HA `promote` jobs need nothing. v8's new options were checked and none were adopted: `include-commits` would only add the HA add-ons' `chore:` promote commits (pre-excluded anyway) in a new reference format the `promote` jobs don't parse; `change-title-escapes` fixes no real problem, because GitHub doesn't treat `@scope/pkg` in a release as a mention (every fleet release reports `mentions_count: 0`); and v8 adds no count variable that could replace the summary step.

Per repo, when Renovate's `ci: update release-drafter/release-drafter action to v8` PR opens (a major, so it soaks 7 days and waits for review):

1. Push one commit to the PR branch that changes `.github/release-drafter.yml`'s first line to `_extends: owine/renovate-config:/release-drafter-v8.yml`. Leave every other key alone. Never merge the PR without this commit.
2. After it merges, run release-drafter twice in a row (CLAUDE.md, Verifying). The run log must name `release-drafter-v8.yml` as the fetched config, `gh release list` must show exactly one draft with the repo's tag prefix, and the body must match the draft from before the merge, apart from entries merged since.

To check a draft without a workflow run, use the CLI each version ships on npm (`npm i release-drafter@<version>` in a scratch directory; v8 needs Node 24.16+). It writes nothing with `--dry-run`:

```sh
GITHUB_TOKEN=$(gh auth token) npx release-drafter owine/<repo> --config release-drafter.yml --dry-run --json
```

`--config release-drafter.yml` reads the consumer's own file, `_extends` included. `--config file:<path>` reads a local file instead (an `_extends: file:<path>` in it resolves relative to that file, which is how to test an unmerged shared config). `--from <prev-tag> --to refs/tags/<tag>` replays a past release, but only for tags the repo cut with release-drafter: v7 reads the config at the target ref.

Until the first consumer has been verified on v8, onboard new repos on v7 with the snippets below; they move with the fleet. When the last consumer has moved, delete `release-drafter.yml` and `test/release-drafter-v8.mjs`, point `test/release-drafter.mjs`, `test/release-summary.mjs` and `test/alpine-line.mjs` at `release-drafter-v8.yml`, and switch the Onboarding snippets to v8. The `-v8` name stays: consumers aren't edited a second time, and a future breaking major gets its own file the same way.

### Onboarding a repo

This is the procedure the six release-please repos followed to cut over, and the one to follow for any new consumer. Do one repo at a time. Phase A is additive and safe to merge any time. Do Phase B only after Phase A's check passes.

**A repo that never ran release-please** skips Phase A step c (the comparison) and Phase B steps a–f, but **keeps Phase B step g**: confirm `main` is green, publish the first release, and watch the downstream run end to end. It needs Phase A steps a and b, plus a publish workflow modeled on the canonical one for its release shape above.

If the repo has no releases yet, publish its first one by hand, in the tag shape step a expects, **before** adding release-drafter. The first draft then starts from that release instead of spanning the whole history:

```sh
gh release create v1.0.0 --target main --notes "First versioned release."
```

**Phase A: additive (release-please stays live)**

a. Add `.github/release-drafter.yml`:

   ```yaml
   _extends: owine/renovate-config:/release-drafter.yml
   ```

   The base assumes tags are `vX.Y.Z`. Check the repo's existing tags (`gh release list`). If they're shaped differently, override **all three** tag settings. `tag-prefix` decides which existing releases count as "the last release", so a wrong prefix makes the draft start from scratch. For bare `X.Y.Z` tags:

   ```yaml
   _extends: owine/renovate-config:/release-drafter.yml
   tag-prefix: ''
   tag-template: '$RESOLVED_VERSION'
   name-template: '$RESOLVED_VERSION'
   ```

   Besides those, set only `footer:` (see Footer above). Categories, replacers and `group-changes` stay shared: `_extends` merges top-level keys, so setting any of them replaces the whole shared list. The `_extends` is read with the workflow's `GITHUB_TOKEN`, which only works because this repo is public.

b. Add `.github/workflows/release-drafter.yml`:

   ```yaml
   name: release-drafter

   "on":
     push:
       branches: [main]
     workflow_dispatch:

   permissions: {}

   concurrency:
     group: release-drafter
     cancel-in-progress: true

   jobs:
     update-draft:
       runs-on: ubuntu-26.04
       timeout-minutes: 10
       permissions:
         contents: write
         pull-requests: read
       steps:
         - id: draft
           uses: release-drafter/release-drafter@d1a19e60e81a7e650d00a7de9277f87e439117ea # v7.11.0
           with:
             commitish: main
         # …then the summary step (see Summary line above)
   ```

   It uses the default `GITHUB_TOKEN`, with no App token. Writing a draft triggers nothing downstream. When a human publishes the draft in the UI, `release: published` fires as that human, so downstream workflows run. (A release *published* by `GITHUB_TOKEN` would not trigger them, so never set `publish: true` here.)

c. After it merges, check the draft release against what release-please would release. **If the check fails, stop and report. Don't start Phase B.**
   - **A release-please PR is open:** compare the draft with it. They must agree on the **version** and on **which entries appear in which section**. Expected differences: heading text, PR links instead of SHAs, and `perf`/`revert` entries now shown. If the version or the set of entries differs, the check fails.
   - **No release-please PR is open** (only hidden types merged since the last release): the latest release-please run log on `main` must say `No user facing commits found … skipping`, and the draft must read `_No user-facing changes._` with a patch version. The "must agree on version" rule doesn't apply here: release-please proposes no version, and the patch version is release-drafter's placeholder (see "A draft always exists" above). Any entry in the draft fails the check.

   **Optional stronger check: replay a past release.** A range of only hidden types passes without testing sections, prefix stripping or `!`. To test those, dry-run the draft over the range of an earlier release and compare it with that release's `CHANGELOG.md` entry. In v7, `from` is only the comparison baseline: the draft lists PRs from `from` to `commitish`, but the version still resolves from the latest *published* release, and `from` doesn't choose which draft is updated. `dry-run: true` writes nothing. To replay `vB` (previous tag `vA`), push a scratch branch that changes the step's `with:` to:

   ```yaml
           with:
             commitish: refs/tags/vB
             from: vA
             filter-by-range: '<A+1'   # e.g. '<1.10.1' when vA is v1.10.0
             dry-run: true
   ```

   `filter-by-range` limits the releases that count as "the last release" to `vA` and older, which is what makes `$PREVIOUS_TAG` (and the compare line) `vA`. Also give the scratch workflow its own `concurrency.group` (e.g. `release-drafter-replay`) so it can't cancel a run on `main`.

   Run it with `gh workflow run release-drafter.yml --ref <branch>`. The job log prints `[dry-run] Would update existing release … with payload: {…}`; compare its `body` with `vB`'s `CHANGELOG.md` entry, then delete the branch unmerged. Sections and entries must match, with the same expected differences as above. One more expected difference: a `!` entry appears only under ⚠ Breaking Changes, while release-please's CHANGELOG also repeated it under its type's section. Compare the **bump level** (`vA`→`vB`), not the version number, which is computed from the latest release. Pick a range with `feat`/`fix` entries, ideally a scoped one and a `!`.

**Phase B: cutover**

Steps a–d go in **one PR**. Removing the release-please job (a) without rewriting the workflows that consume its outputs (b) in the same merge leaves those workflows broken or never triggered, and the next release ships without its artifacts. Steps e–g follow once that PR merges.

a. Delete the release-please workflow (or its job), `release-please-config.json`, `.release-please-manifest.json`, and every `x-release-please-*` marker (`grep -rn x-release-please`).

b. Make every publish/build trigger that keyed off release-please's output run on:

   ```yaml
   "on":
     release:
       types: [published]
   ```

   In that run, `GITHUB_REF` is `refs/tags/<tag>` and `GITHUB_SHA` is the tagged commit. Replace any `needs: release-please` / `if: steps.release.outputs.release_created` plumbing with that trigger.
   - **Remove the old `push: tags: [...]` trigger** from the same workflows. Once `push:` lists only `branches:`, the tag that publishing a release creates doesn't also start a push run. If you leave it, every release builds twice.
   - **`release: published` runs the workflow file at the tagged commit**, not the one on `main`. A draft published on a commit from before Phase B would run the old file, which has no `release:` trigger, so nothing would build. The workflow's `commitish: main` normally prevents that; don't retarget the draft to an older commit in the UI.
   - **Audit every `github.event_name`/`github.ref` condition** in the consuming workflow. A gate like `if: github.event_name == 'push'` is now false on release runs. docker/metadata-action's `type=ref,event=tag` checks for `refs/tags/`, not the event name, so it keeps working.

c. `CHANGELOG.md`:
   - **Home Assistant add-ons keep it.** The promote job prepends the published release's body.
   - **Every other repo freezes it.** Leave the history, and add a note at the top: `Releases after vX.Y.Z are documented in [GitHub Releases](https://github.com/owine/<repo>/releases).` Also reword the Keep-a-Changelog boilerplate: "All notable changes to this project will be documented in this file" contradicts the freeze note. nut-cgi used `All notable changes up to vX.Y.Z are documented in this file.`

d. Update CLAUDE.md, README and CONTRIBUTING wherever they describe release-please or release PRs. Drop release-please paths (`release-please-config.json`, `.release-please-manifest.json`, `CHANGELOG.md` where frozen) from workflow `paths:`/`paths-ignore:` filters, `.dockerignore`, and any similar path lists. While you're in those lists, drop entries for files that never existed (nut-cgi had a stale `version.txt` entry).

e. Close the open release-please PR and delete its branch (`release-please--branches--main…`). **Ask before deleting the `autorelease: pending` / `autorelease: tagged` labels.**

f. List any `RELEASE_APP_*` secrets, `release` environment and GitHub App that no remaining job uses. Report the list for the human to remove by hand; don't remove them.
   - A user `gh` token can't list GitHub App installations (403). To identify the App, check the author of a past release-please PR: `gh pr view <n> --json author` returns `app/<slug>`.
   - Check `gh secret list` for other secrets the migration left unused, not just `RELEASE_APP_*` (nut-cgi had a stale `ANTHROPIC_API_KEY`).

g. Before the human publishes, check that the latest `main` build is green (`gh run list --branch main`). Where promote waits on a scan, a red `main` means the release gets a tag but no image. On nut-cgi, a stale gha cache layer kept a fixed transitive apk CVE in the image; a `workflow_dispatch` run with force-rebuild fixed it. Then the human publishes the first draft. Watch the downstream `release: published` run through to the end, and check the tag and the artifacts it produced.

## Supply-chain posture

- **`rangeStrategy: pin`** — caret/tilde ranges become exact versions in `package.json`/`pyproject.toml`.
- **`minimumReleaseAge: 3 days`** baseline (majors: 7 days) — soak window so a yanked/compromised release is caught before it lands; majors additionally require manual review.
- **`minimumReleaseAgeBehaviour: timestamp-optional`** — a timestamp-less release is treated as stable rather than held by the soak above.
  - Renovate 42's default (`timestamp-required`) marks any release lacking a publish timestamp as *pending indefinitely*.
  - Combined with the soak, that permanently freezes Docker updates from registries that don't expose timestamps: GHCR, Quay, `mcr.microsoft.com`, most private/Artifactory registries.
  - Docker Hub (and npm/PyPI/crates.io/etc.) still get the real soak — they provide timestamps. Timestamp-less registries skip it (they can't be soaked either way, so the choice is *flow* vs *deadlock*).
- **`vulnerabilityAlerts`** override — CVE fixes skip the soak and automerge.
- **Pins run off-schedule** — `pin` and `pinDigest` carry `schedule: ["at any time"]`, so a new dependency is pinned as soon as Renovate sees it instead of floating until the next Mon/Wed/Fri. Neither type changes the resolved version or the resolved artifact — only how it is written down: `pin` rewrites a range to the version already resolving under it, `pinDigest` appends the digest the tag already points at. `digest` is **not** included — a digest *refresh* re-points an unchanged tag at different bytes, so it stays in the reviewed scheduled bundle. With `automerge.json` these land on their own `pins` branch (see below).
- **`helpers:pinGitHubActionDigests`** — every `uses:` resolves to a 40-char commit SHA.
- **`pinDigests: true`** for Dockerfiles — base images pinned by `@sha256:` digest.
- **`osvVulnerabilityAlerts`** + **`security:openssf-scorecard`** — extra vuln signal beyond GitHub's native alerts.

## zizmor: GitHub Actions security lint

Every owine repo runs [zizmor](https://docs.zizmor.sh) in CI and fails on any
finding at **medium** severity or above. This repo's
`.github/workflows/zizmor.yml` is the canonical copy. To adopt it, copy the
file and change only `runs-on:` to the runner label the repo already uses.

```yaml
name: zizmor

on:
  push:
    branches: [main]
  pull_request:

permissions: {}

jobs:
  zizmor:
    runs-on: ubuntu-26.04 # the repo's existing label
    timeout-minutes: 10
    permissions:
      contents: read # checkout
      actions: read # zizmor's online audits read workflow and action metadata
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      - uses: zizmorcore/zizmor-action@1b4550e929643b8b26a62303c6bd64814271a4f1 # v0.9.2
        with:
          advanced-security: false
          min-severity: medium
```

- **`permissions: {}` at the top**, so the workflow starts with no token
  scopes, and the job asks for only `contents: read` and `actions: read`.
- **`persist-credentials: false`**: zizmor reads the tree and needs no git
  credentials left in `.git/config`.
- **`advanced-security: false`**: findings go to the job log and fail the
  job. The default uploads SARIF to GitHub code scanning instead, which a
  private repo has only with Advanced Security, and some fleet repos are
  private.
- **No `version:` input, on purpose.** zizmor-action doesn't pull an image.
  It installs zizmor from hash-locked lockfiles in its own tree
  (`support/locks/zizmor-<version>.txt`), and the default `latest` reads
  `zizmor-latest.txt` from that tree (at v0.9.2: `zizmor==1.33.1` plus
  hashes). So the Action's digest pin already pins the CLI exactly, and the
  Action's own Renovate bump moves both, as one `ci:` update. Setting
  `version:` breaks that:
  - The Action rejects any CLI it ships no lockfile for ("Unknown version …;
    was it released after this action?"), and its lockfiles arrive in a
    later Action release (zizmor 1.33.1 on 2026-11-22, Action v0.9.2 on
    2026-11-24).
  - Renovate still tracks the input natively, as a `uses-with` dep on
    `ghcr.io/zizmorcore/zizmor` (datasource `docker`, Renovate's
    `known-actions`). GHCR serves no release timestamps, so that dep skips
    the 3-day soak that the Action half gets.
  - Each CLI release would therefore land days ahead of an Action that can
    run it, turning the zizmor job and the shared CI bundle red.
- **A zizmor bump can turn CI red.** New zizmor releases add audits, and they
  reach you through the Action's bump. Fix the new finding (or ignore it,
  below) in a PR to `main`, not on Renovate's branch, which would stop
  Renovate from rebasing it. The bump then rebases and goes green. Until
  then it can't merge: `zizmor` is a [required check](#required-check).

**Run it locally** with the version CI runs. The first line of the zizmor
step's log names it (`🌈 zizmor v1.33.1`), or read it from the pinned
Action's lockfile:

```sh
gh api "repos/zizmorcore/zizmor-action/contents/support/locks/zizmor-latest.txt?ref=<action-sha>" \
  -q .content | base64 -d | head -1   # prints the pin line, e.g. zizmor==1.33.1
GH_TOKEN=$(gh auth token) uvx zizmor@<version> --min-severity medium .
```

The token lets the online audits run, as they do in CI. Write `<version>` in
docs. Don't copy the literal into a doc: nothing tracks it there, so it goes
stale on the next bump.

### Required check

`zizmor` is a **required status check** in each repo's `main` ruleset.
Renovate's PR automerge (`automergeType: pr`) turns on GitHub's auto-merge,
which waits only for required checks. If zizmor isn't required, a bump that
turns it red still merges.

- **Require it last.** Add `zizmor` to the ruleset only after `zizmor.yml` is
  on `main` and has run green there. A required check that never runs never
  reports, and every PR waits on it forever.
- **Never add `paths:` or `paths-ignore:` to `zizmor.yml`**, for the same
  reason: a PR the filter skips never gets a `zizmor` check, so it can't
  merge.
- **Turn on Dependabot alerts first**: alerts only, not Dependabot security
  updates (Renovate opens those PRs). The accepted risk below depends on them.

  ```sh
  gh api -X PUT repos/owine/<repo>/vulnerability-alerts
  gh api -i repos/owine/<repo>/vulnerability-alerts | head -1   # 204 = on, 404 = off
  ```

**Accepted risk: red for reasons outside the repo.** A few audits can turn
red with no change in the repo: `known-vulnerable-actions` when a new
advisory names a pinned Action, `archived-uses` when an upstream repo is
archived. The usual fix for a vulnerable Action is the `security updates` PR
from this repo's `vulnerabilityAlerts` block, which opens at any time with no
waiting period and automerges. Renovate opens that PR only from GitHub's
Dependabot alerts (its OSV feed has no GitHub Actions ecosystem), so in a repo
with alerts off, nothing opens a fix. If no fixed version exists, or for
`archived-uses`, replace the Action or add a justified ignore in the affected
repo ([Ignoring a finding](#ignoring-a-finding)). This is why zizmor can gate
merges when Trivy image scans don't: the fix is always in the repo's own
hands.

**Adding it to the ruleset.** Use the check-run name `main` reports. If any
existing entry carries an `integration_id`, give `zizmor` its own check-run's
app id (GitHub Actions is 15368). Never copy another entry's id: rulesets can
mix apps (GitGuardian, Cloudflare Workers Builds). Write the whole ruleset
back, then re-read it and confirm that only the list changed:

```sh
gh api repos/owine/<repo>/commits/main/check-runs -q '.check_runs[] | [.name, .conclusion, .app.id] | @tsv'  # zizmor  success  15368
app=$(gh api repos/owine/<repo>/commits/main/check-runs -q '.check_runs[] | select(.name == "zizmor") | .app.id')
gh api repos/owine/<repo>/rulesets -q '.[] | [.id, .name, .target] | @tsv'   # main's ruleset id
gh api repos/owine/<repo>/rulesets/<id> > before.json
# Guard: the ruleset has a required_status_checks rule and doesn't list zizmor yet.
jq -e '[.rules[] | select(.type == "required_status_checks")] | length == 1
       and all(.[0].parameters.required_status_checks[]; .context != "zizmor")' before.json
jq --argjson app "$app" '{name, target, enforcement, conditions, bypass_actors, rules: [.rules[]
     | if .type == "required_status_checks"
       then .parameters.required_status_checks += [{context: "zizmor"}
            + (if any(.parameters.required_status_checks[]; .integration_id != null)
               then {integration_id: $app} else {} end)]
       else . end]}' before.json > after.json
gh api -X PUT repos/owine/<repo>/rulesets/<id> --input after.json > /dev/null
gh api repos/owine/<repo>/rulesets/<id> > now.json
strip='del(.updated_at) | del(.rules[] | select(.type == "required_status_checks") | .parameters.required_status_checks)'
diff <(jq -S "$strip" before.json) <(jq -S "$strip" now.json) && echo unchanged   # bypass, conditions, other rules
jq -c '.rules[] | select(.type == "required_status_checks") | .parameters.required_status_checks' now.json
```

If the guard prints `false`, stop. Either `zizmor` is already required, or
the ruleset has no `required_status_checks` rule. In the second case, add the
rule yourself: the `jq` step would change nothing, and the diff would still
print `unchanged`.

### Ignoring a finding

Fix the finding when you can. When it is a false positive or an accepted risk:

1. **Prefer an inline ignore with a reason**, on the line zizmor reports:

   ```yaml
   uses: some/action@<sha> # v1.2.3 # zizmor: ignore[<rule>] <why this is safe>
   ```

   zizmor ignores the text after `]`, so the reason stays next to the code it
   excuses. A bare `ignore[rule]` with no reason is not accepted in this fleet.
2. **Use `.github/zizmor.yml` only when no inline place works**: the line is
   one another tool reads, or a comment there would change what the line
   means. Ignore by **file name only**:

   ```yaml
   rules:
     <rule>:
       ignore:
         - <file>.yml # why: …
   ```

   Never add `:line` or `:line:col` entries. They point at a position, and the
   next edit above it moves the finding off that line. The ignore then
   silently applies to the wrong line and the real finding comes back.

**The standing exception: `apk-arch-rerun` callers.** The six `:alpine`
consumers call `owine/renovate-config/.github/workflows/apk-arch-rerun.yml@<sha> # main`
([apk architecture lag](#consumer-notes--caveats)). zizmor's
`ref-version-mismatch` (medium) fires whenever `main` has moved past the
pinned SHA, which is most days, until Renovate's digest bump lands. Each of those
consumers ignores that one rule for that one file:

```yaml
# .github/zizmor.yml
rules:
  ref-version-mismatch:
    ignore:
      # Digest-pinned to this repo's `main`, which moves daily; Renovate bumps
      # the digest (owine/renovate-config README, apk architecture lag).
      - apk-arch-rerun.yml # ha-hetrixtools-agent: apk-arch-rerun.yaml
```

Do **not** put this ignore inline on the `uses:` line. Renovate reads that
line's trailing `# main` as the ref the digest tracks, and anything appended
there breaks the bump. Every other `uses:` stays on the default rule: a
mismatched version comment on a tag pin is a real finding.

## Consumer notes & caveats

- **Action `version:` inputs are never digest-pinned.** The `github-actions`
  manager extracts up to three deps from one annotated step — the `uses:` line
  (depType `action`), the action's `version:` **input** for actions it knows how to
  read (depType `uses-with`), and a third from the `# renovate:` annotation via
  `default.json`'s customManagers. Only the first has somewhere to put a digest. A
  manager-wide `pinDigests: true` therefore hard-errors the branch with
  `Error updating branch: update failure`, and the upgrade sits under **Errored** on
  the Dependency Dashboard. `default.json` negates `pinDigests` for `uses-with`.
  - Negating `pinDigests` here removes an impossible operation, not a control: a
    `version:` input has no digest slot to begin with. The version is still
    extracted, tracked and updated — only the unwritable digest is skipped.
  - If a repo carries both a `# renovate:` annotation **and** an action whose
    `version:` input Renovate reads natively, the same literal is tracked twice.
    The two deps resolve against **different release streams** (the annotation's
    datasource vs. the action's native one — e.g. `pypi:ruff` vs.
    `github-releases:astral-sh/ruff`), so the updates agree only as long as those
    streams agree. They did in the observed case (both `0.16.8`); when they drift,
    one branch carries two updates rewriting the same literal to different values.
    Drop the annotation — native `uses-with` extraction already covers it.

- **Pins can still wait for the schedule inside an ecosystem group.** The groups in
  `node.json`/`python.json` and `docker.json`'s `github-actions-*` rules set no
  `matchUpdateTypes`, so they match `pin`/`pinDigest` too and, being extended later,
  win the group name over `automerge.json`'s `pins`. A pin swept into one of those
  branches still runs at any time when it is that branch's **only** pending upgrade;
  it waits for the next Mon/Wed/Fri only when a version bump in the same group is pending in the
  same run. Accepted rather than fixed: excluding pins from ~55 grouping rules would
  push a scheduling concern into every ecosystem rule in the fleet and rot on the next
  group added. `dockerfile bases` is the one exception — it named `pinDigest`
  explicitly, and `pinDigest` is the conversion that recurs, since every new `FROM`
  line produces one.

- **Runner labels reached indirectly are now tracked.** The built-in
  `github-actions` manager extracts runner images from literal `runs-on:`
  values only — the Renovate docs say so outright for env-var indirection. Any
  label reached another way was invisible, so merging Renovate's PR shipped a
  **split-brain build** (test jobs on the new image, container builds on the
  old) that stayed **green**, because both images work and nothing flags the
  mismatch. `default.json` adds a `github-runners` customManager covering the
  three shapes, all seen in this fleet (the first two are still in use):

  ```yaml
  # a. matrix.include[] — doc-scanner, youth-activity-scheduler, nut-cgi,
  #    house-manager, trip-tracker, labelprint, ha-hetrixtools-agent
  include:
    - { platform: linux/arm64, runner: ubuntu-26.04-arm }

  # b. workflow_call input default — compose-workflow (feeds runs-on: ${{ inputs.runner }})
  inputs:
    runner:
      type: string
      default: 'ubuntu-24.04'

  # c. JSON string inside a run: step — no current consumer. The last one moved
  #    to a static matrix.include (shape a) in trip-tracker #433.
  - run: echo 'matrix=[{"runner":"ubuntu-26.04"}]' >> "$GITHUB_OUTPUT"
  ```

  Shape c stays on purpose. It is not a pattern of its own, only the optional
  quotes around `runner` in shape a's pattern. Those cost nothing, and they keep a
  future JSON-built matrix from going invisible. `test/fixtures/runner-json-in-run.yml`
  keeps it tested.

  **The capture mirrors the built-in manager's own regex**
  (`^\s*(?<depName>[a-zA-Z]+)-(?<currentValue>[^\s]+)`): `currentValue` takes
  the whole remainder, **suffix included**. The `github-runners` datasource
  carries `26.04-arm`, `15-large` and `15-intel` as *distinct versions* —
  `24.04-arm` is not `24.04` with decoration. Capturing a bare `\d+\.\d+`
  and letting the suffix sit outside the match looks tidier and is wrong: it
  files the arm runner under the x64 runner's version. Matching byte-for-byte
  also makes these deps share a `branchName` with the literal `runs-on:` ones,
  so both edits land in **one** PR — which is the whole point. Verified by dry
  run: `ubuntu-22.04` (runs-on) and `ubuntu-22.04` (matrix) both resolve to
  `renovate/ubuntu-24.x`, and `22.04-arm` → `24.04-arm`.

  There is no `autoReplaceStringTemplate` on purpose — the default value-only
  replacement rewrites exactly the `currentValue` span. Nothing is required of
  the consumer; these deps commit as `ci:` via the existing
  `matchFileNames: ['.github/workflows/**']` rule.

- **`alpine.json` is packageRules-only, and apk extraction is now built in.**
  Since Renovate **44.96.0** the `dockerfile` manager extracts
  `RUN apk add pkg=version` pins by itself, as `datasource: apk` /
  `depType: install`
  ([#45691](https://github.com/renovatebot/renovate/pull/45691)). The
  consumer-side `customManager`, the preset's `customDatasources` block, the
  `alpine_X_Y/` `depNameTemplate` and the `extractVersionTemplate` are all
  **gone** — delete them. Verified across the fleet at 44.97.1 (the fleet's
  Mend-hosted runner picked it up on 44.96.3): the built-in
  extractor finds exactly the same 40 pins the regex did, in all five consumer
  repos, with no dep on either side only.

  One thing the consumer must still supply: the registry URL naming its Alpine
  release line. The datasource's default is
  `branch=latest-stable&components=main`, which does **not** follow your base
  image.

  ```json
  {
    "matchDatasources": ["apk"],
    "registryUrls": ["https://dl-cdn.alpinelinux.org/alpine?branch=v3.24&components=main,community&arch=x86_64"]
  }
  ```

  The branch must be a **literal**: Handlebars in `registryUrls` is
  custom-datasource-only (`datasource/custom/utils.js`), so the old
  derive-it-from-the-depName trick cannot work for a built-in datasource. Renovate
  builds `<base>/<branch>/<component>/<arch>/APKINDEX.tar.gz` from the query
  params and rejects any unknown param, so a typo fails loudly. Upstream
  [#45706](https://github.com/renovatebot/renovate/issues/45706) will auto-detect
  this from the base image; when it lands, this rule can be deleted outright.

- **`main` and `community` go in ONE url, and the silent-miss trap is gone.**
  The `apk` datasource uses `registryStrategy: "merge"` (the opposite of custom
  datasources' `"first"`), so `components=main,community` fetches both indexes
  and aggregates the releases. A community package no longer needs its own
  override, and can no longer be silently untracked by being pointed at `main`.
  Verified: all 19 pins in `claude-terminal-home-assistant` — including the six
  community ones (`npm`, `py3-aiohttp`, `py3-beautifulsoup4`, `ttyd`, `vim`,
  `yq-go`) — resolve from the single merged URL. A component that simply does
  not carry a package logs a harmless per-component
  `No matching packages found` at debug level.

- **`rangeStrategy` must be `replace` for apk — the preset forces it, do not
  undo it.** `default.json` sets a top-level `rangeStrategy: "pin"`. The
  `dockerfile` manager *supports* `pin` (it pins base-image digests), so apk
  deps inherit it; the old `custom.regex` manager does not support `pin` and
  silently fell back to `replace`, which is why this never surfaced before. It
  matters because an APKINDEX carries **only the newest build** of each package:
  a pin that has already drifted is absent from the release list, and
  `getCurrentVersion`'s `pin` branch then returns `null`, so Renovate logs
  `No currentVersion or lockedVersion found`, sets `skipReason: invalid-value`
  and proposes **nothing**. The pins that most need an update are exactly the
  ones that would go dark. Only the `replace` branch reaches the
  `isVersion(currentValue) → currentValue` fallback. Measured on 44.97.1 against
  `nut-cgi`: under `pin`, its stale `curl` and `openssl` pins produced no
  updates; under `replace`, they produce the same bumps the retired
  `custom.alpine` datasource did.

- **The Alpine release line now lives in `registryUrls`, and is still
  unmanaged.** When a repo bumps its Alpine base image (`3.24` → `3.25`) it must
  hand-edit `branch=v3.24` → `branch=v3.25`. That is one edit, in one place, per
  repo — and it is repo-specific, which is why it is not in the shared preset.
  To protect the coupling, `alpine.json` gates **base-image `minor` bumps**
  (`datasource: docker`, `packageName: alpine`) to manual review — they are the
  ones that cross release lines and demand the hand-edit. Base-image `patch`
  bumps stay within the line, leave the URL valid, and automerge normally. The
  same gate exists in `home-assistant.json` for `ghcr.io/home-assistant/base`,
  whose tag *is* the Alpine line.

- **Verify a new apk pin by its `currentVersion`, never by dep count.** A
  package that is absent from every listed component yields no releases and no
  update; the dep count is unchanged either way, because it comes from the
  Dockerfile, not from the lookup. Assert instead that every `apk` dep in
  `renovate --platform=local --dry-run=full` output carries a non-null
  `currentVersion`. To check membership directly:

  ```bash
  PKG=tini; LINE=v3.24
  for R in main community; do
    hit=$(curl -s "https://dl-cdn.alpinelinux.org/alpine/$LINE/$R/x86_64/APKINDEX.tar.gz" \
          | tar -xzO APKINDEX 2>/dev/null | grep -A1 "^P:$PKG$" | grep '^V:' | head -1)
    printf '%-10s %s\n' "$R" "${hit:--}"
  done
  ```

  Renovate also skips, with a logged reason, pins it cannot act on: an
  unversioned `apk add bash` (`unspecified-version`) and a version from a
  variable (`contains-variable`). A fuzzy constraint such as `curl=~8.12.1` is
  extracted since
  [#45693](https://github.com/renovatebot/renovate/pull/45693) (merged
  2026-09-18) — the constraint itself becomes the `currentValue` and is
  rewritten only when the version moves outside it (`~8.12.1` → `~8.13.0`).
  Every pin in this fleet is an **exact** `=` pin and should stay that way: the
  `alpine packages` group's automerge rests on a drifted pin failing the Docker
  build loudly, which a `~` constraint would mask by accepting any `-rN`. That
  PR does not change exact-pin handling — `isSingleVersion` is still true for
  them, so `currentValue` and the replace template are unchanged.

  Virtual packages (`--virtual .build-deps`), local `.apk` files and provider
  deps (`so:`, `cmd:`) are ignored outright.

- **apk architecture lag: rerun the build, don't soak it.** Alpine publishes
  each architecture separately, and either one can be late by as long as its
  build takes. nodejs 24.22.3-r0 reached aarch64 2h32m after x86_64. The other
  packages in that rollout were 14s to 5m apart, one of them with aarch64
  *first*. A multi-arch build that runs inside the gap fails on the late
  architecture with `unable to select packages … breaks: world[pkg=ver]`
  (claude-terminal-home-assistant #558, which missed aarch64 by 6 minutes).
  `minimumReleaseAge` can't help. The apk datasource dates a release by the
  APKINDEX `t:` field, the source commit time, which is the same on every
  architecture (for that nodejs, 7h before x86_64 even published). And the
  index keeps only the newest build, so during the gap no pin builds
  everywhere and main's own pin is already gone from the early architecture. A
  soak only lengthens that window. `alpine.json` keeps `0 days` on purpose.

  The fix is to rerun the failed jobs once every architecture has the pins.
  The reusable workflow
  [`.github/workflows/apk-arch-rerun.yml`](.github/workflows/apk-arch-rerun.yml)
  does exactly that. For each open renovate[bot] PR whose latest build run
  failed with `unable to select packages` in its log, it reads the `apk add`
  pins from the PR head's Dockerfile and looks each one up in the APKINDEX of
  every architecture and component. If every pin is everywhere, it runs
  `gh run rerun <id> --failed`. Otherwise it logs which pin is missing where
  and tries again next tick. It leaves any other failure alone, stops at
  `max-attempts` (default 3, so at most two automatic reruns), and only ever
  reads the indexes as text. All six `:alpine` consumers build amd64 + arm64,
  so each one carries this caller as
  `.github/workflows/apk-arch-rerun.yml`:

  ```yaml
  name: apk arch-lag rerun

  on:
    schedule:
      - cron: '17,47 * * * *'
    workflow_dispatch:

  permissions:
    actions: write
    pull-requests: read
    contents: read

  jobs:
    rerun:
      # Write @main; Renovate pins it to a digest (`@<sha> # main`) and keeps
      # bumping it. Both PRs automerge.
      uses: owine/renovate-config/.github/workflows/apk-arch-rerun.yml@main
      with:
        workflow: ci.yml          # the workflow that builds the image on PRs
        dockerfile: Dockerfile    # the Alpine line is read from it, per PR head
        # arches: x86_64 aarch64  (default; Alpine's names, not Docker's)
        # components: main community  (default)
        # dry-run: true           (log only; use it for the first dispatch)
  ```

  | Repo | `workflow` | `dockerfile` |
  | --- | --- | --- |
  | claude-terminal-home-assistant | `test.yml` | `claude-terminal/Dockerfile` |
  | ha-hetrixtools-agent | `boot.yaml` | `hetrixtools-agent/Dockerfile` |
  | doc-scanner | `ci.yml` | `Dockerfile` |
  | house-manager | `ci.yml` | `Dockerfile` |
  | labelprint | `ci.yml` | `Dockerfile` |
  | nut-cgi | `build.yml` | `Dockerfile` |

  Unlike the presets, the caller is **digest-pinned**. `default.json`'s
  `pinDigests` covers the `github-actions` manager's `uses:` refs, reusable
  workflows (depType `workflow`) included; only `uses-with` inputs are
  exempt. So Renovate turns `@main` into `@<sha> # main` on the automerged
  `pins` branch, and proposes a digest bump on the automerged
  `all non-major ci dependencies` branch when `main` moves. That bump is
  **not soaked**. Renovate's `github-digest` datasource dates `main` by its
  head commit, so the 3-day `minimumReleaseAge` restarted with every commit,
  and `main` moves every day or two. It never ran out: doc-scanner,
  ha-hetrixtools-agent and nut-cgi sat on `cd2f3e0` under *Pending Status
  Checks* from 2026-12-04 to 2026-12-20, and the other three moved only when
  ticked. `default.json` exempts this repo's own workflow digests (and the
  first pin) from the soak. It guards against bad upstream releases, and
  consumers already take this repo's presets from the same `main`,
  unsoaked. Closing the pin PR is no opt-out (it automerges first). A merge
  to this workflow reaches each consumer on its next Mon/Wed/Fri run, so the
  six can sit on different digests for a few days. To roll a change out now,
  tick the `owine/renovate-config` digest bump (under *Awaiting Schedule*)
  in each consumer's dashboard.
  Keep changes compatible with the inputs callers still pass: GitHub fails
  a caller that passes an input the workflow doesn't declare. The Alpine
  branch whose
  indexes it checks is read from the Dockerfile at each PR head, per logical
  instruction (`\` continuations joined, comment lines dropped), from a
  `FROM` or a global `ARG` default (an `ARG` before the first `FROM`, either
  quote), with `${NAME}`/`$NAME` resolved from those defaults
  (`ARG ALPINE_VERSION=3.25` + `FROM alpine:${ALPINE_VERSION}`). `alpine:X.Y[.Z]`, `alpine:edge` and the HA base image
  `ghcr.io/home-assistant/base:X.Y` (its tag is the line) name it outright.
  Only when none does is an `-alpineX.Y` suffix tag's line used
  (`node:26.14.0-alpine3.25`), for a Dockerfile whose pins live in such a
  stage. So nothing needs bumping when the line moves, and an `alpine line`
  PR is checked against the new line: before its hand edit, the old-line pins
  show as missing there and it isn't rerun pointlessly. A PR head naming no
  line, or two, is left alone with a warning. Every tick also reads the line
  from the default branch and exits 1 if it finds none, or two different
  ones. There is no input to override it: the `alpine-branch` input it
  replaced was a second copy of the line that failed silently when stale
  (pins looked missing, so nothing was ever rerun), and it was removed once
  all six callers had dropped it. The job exits 1 only for a caller problem
  (a bad input, an index it can't fetch, or no single Alpine line in the
  default-branch Dockerfile), so a misconfigured caller shows red instead of
  quietly doing nothing. A pin in a build stage that runs on only one
  platform is still checked on every architecture. That is conservative: the
  worst case is waiting one more tick.

- **`node:*-alpine` bumps are gated to manual review.** A repo whose Alpine line
  comes from the Node image (`node:24.19.0-alpine` is Alpine 3.24.1) has the
  same coupling with nothing else guarding it — Node moves its Alpine base at
  its own cadence, including on patch rebuilds. `alpine.json` therefore gates
  `node` / `docker.io/library/node` **minor and patch** bumps to
  `automerge: false` + `needs-review`. It sets no `groupName`, so `node.json`'s
  `toolchain-versions` group still co-bumps node and pnpm in one PR — but
  because one non-automergeable upgrade disables its whole branch, **node and
  pnpm bumps stop automerging** in any repo extending `:alpine`. The gate is
  unconditional for `:alpine` consumers, even ones whose Alpine line comes from
  an `alpine:` base instead. `digest`/`pinDigest` are excluded: a same-tag
  rebuild can still re-point a **floating** `-alpine` alias at a new line, an
  accepted gap. An explicit suffix (`node:X-alpine3.24@sha256:…`) closes it and
  is now the recommended form: the line then moves only in a reviewed
  `alpine line` PR (next note). It used to be rejected because docker
  versioning alone freezes the suffix. This is the **third** place `node` is named across these
  presets (with `node.json`'s `toolchain-versions` and `docker.json`'s
  `dockerfile bases` negation list) — keep the three in sync.

- **Alpine line moves come as one reviewed `alpine line` PR.** A digest-pinned
  tag that names its line (`node:26.13.1-alpine3.24@sha256:…`,
  `postgres:19.0-alpine3.24@sha256:…`) never moves that line under docker
  versioning, which treats everything after the first `-` as a fixed
  compatibility key. Once upstream stops publishing for the line, the image
  silently stops updating. `alpine.json` therefore adds a customManager that
  gives each such tag a **second dep on the same line**. The native dep keeps
  moving the app version within the line; the line dep moves the line:

  | Image | Line dep proposes | Why |
  | --- | --- | --- |
  | `node` | same node version, newer line (`26.13.1-alpine3.23` → `26.13.1-alpine3.24`) | a node version change must ride `toolchain-versions` with `.nvmrc`/`engines`; docker-node builds every release on its two newest lines and drops one only when adding a newer, so it can't deadlock; but a new line is built only for each node line's current release |
  | anything else | newest line within the app major, app minor/patch included (`redis:8.4.8-alpine3.22` → `8.12.0-alpine3.23`) | other upstreams don't backfill (redis 8.4.x exists only on 3.22, 8.6+ only on 3.23), so a line-only move would deadlock |

  The line dep's value is the **whole tag**, so the digest lookup resolves the
  real `…-alpine3.24` tag and the image stays digest-pinned. Line deps share the
  `alpine line` group with `alpine:X.Y` minor bumps (formerly `alpine base
  image`), so the runtime base and every suffixed image cross in **one** PR,
  never automerged. Neither member is soaked (`minimumReleaseAge: "0 days"`);
  the PR's review gates it, as for apk. A soak never held a merge here anyway:
  `renovate/stability-days` sits on Renovate's own commit, and the hand-edit
  commit every line PR needs (below) carries no such status. Requiring the
  check in a ruleset wouldn't help either (no consumer does): the head commit
  never gets it, so the PR could never merge. The line deps also keep
  `internalChecksFilter: none`, so a soak re-added later can't drop one off
  the branch.

  The soak was also the only delay against a briefly **single-arch** tag.
  docker-library's `library/<image>` index comes from a publish job that runs
  every 3 hours and pushes whichever architectures exist at that run
  (`alpine:3.25.0`'s riscv64 joined a run later than the rest). A line dep can
  then pin the digest of an amd64-only index. The line PR's multi-arch CI build
  is what catches it: if its arm64 build fails with no matching manifest,
  check the tag's architectures on Docker Hub, and once the index is complete,
  rebase the PR to refresh the digest (before the hand-edit commit; a rebase
  after it deletes the hand edits). A consumer that deploys to an architecture
  its CI doesn't build should check the tag's architecture list before merging.
  Same-line, digest and pinDigest steps stay with the native dep.
  (The minor first carried `internalChecksFilter: none` too. That is inert on a
  `matchUpdateTypes` rule, because lookup reads it before update-type rules
  apply. So Alpine 3.25.0 sat in Pending Status Checks, off the branch.)

  **Working the PR, in this order:**

  1. **It usually opens half-moved.** In a repo with a runtime `alpine:` base
     it opens with that alone (it publishes first), and the build fails until
     the hand edit, since the apk pins are still on the old line. Line deps
     join later, for three reasons (below).
  2. **Wait until every line dep has joined**: one per digest-pinned
     `image:X.Y[.Z]-alpineA.B@sha256:…` tag in your Dockerfile
     (`postgres:19.0-alpine3.24` counts too). Only those are tracked (not a
     digest-less tag or a variant after the line; see "Not tracked" below),
     so don't wait for the others. A rebase or a dashboard re-run loses
     nothing at this stage. But it re-resolves digests, so if a new tag is
     still missing an architecture, wait for its index to complete first (the
     single-arch note above).
  3. **Then hand-edit, once**, what Renovate can't: bump `branch=` in the apk
     `registryUrls` and move the apk pins to the new line. (Renovate reads
     `registryUrls` from the base branch, so it looks the pins up on the old
     line until this PR merges. `apk-arch-rerun.yml` needs no edit: it reads
     the line from this PR's Dockerfile, so it checks the pins against the
     new line, and after the merge its run logs `Alpine line on the default
     branch: vX.Y`.) After
     a commit that isn't Renovate's, Renovate marks the branch edited and stops
     updating it. A line dep that publishes later is never added, and ticking
     rebase deletes the hand edits. If one is still days out (postgres for
     3.25), merge without it only if nothing holds that image to the
     runtime's line (no tripwire on it, nothing copied from it into the
     runtime); it then opens its own `alpine line` PR afterwards. Otherwise
     wait, or remove the dependency (house-manager #776 dropped its pgclient
     stage).
  4. **Keep the `deps` type** if you retitle before squashing (a scope is
     fine: `deps(image): …`). `build:` and `chore:` are pre-excluded by
     `release-drafter.yml`, so the crossing would drop out of the release
     notes and bump nothing. Renovate's own title, `deps: update alpine line
     to vX.Y`, needs no edit.

  Why line deps join late: **Upstream lag**, which every consumer hits:
  `alpine:` publishes first, and the docker-library images follow through an
  official-images PR, per-arch builds and a 3-hourly publish job (Alpine 3.25:
  `alpine:3.25.0` at 02:24 UTC, `node:26.14.0-alpine3.25` at 20:40, postgres
  days later). **A repo behind on node**: a new line is built only for each
  node line's current release, so the line dep joins once the
  `toolchain-versions` node bump merges. Don't move the node tag by hand.
  **Mend's cache**: hosted Renovate overrides `datasource-docker-hub-tags` to
  90 minutes, so a new Docker Hub tag can stay invisible that long, manual
  runs included. The symptom is a detected `<img> (alpine line)` dep with no
  update and no pending entry. If the tag is on Docker Hub but the PR still
  lacks it, re-run at least 90 minutes after it appeared. A local
  `renovate --platform=local --dry-run=lookup` with an empty
  `RENOVATE_BASE_DIR` (and `RENOVATE_CACHE_DIR` unset, so the cache starts
  empty under it) tells a stale hosted cache from a config problem.

  To see where a missing line dep is stuck:
  - **Renovate side:** download the Mend job log (developer.mend.io, the
    repo's job; JSON lines). Grep `"depName":"<img> (alpine line)"` and read
    its `updates`. Read the run's "HTTP statistics": no `hub.docker.com`
    among its hosts means the Hub tag list (fetched from
    `hub.docker.com/v2/repositories/<repo>/tags`, cache namespace
    `datasource-docker-hub-tags`) came from the package cache. The converse
    doesn't hold: that entry lists hosts only (the per-URL breakdown is
    trace-level, absent from Mend's debug log), so a `hub.docker.com` host may
    be another image's fetch; then use the local `--dry-run=lookup` above.
    Registry
    `/v2/<repo>/tags/list` requests appear only for other registries, or as
    the fallback when the Hub API fails. Also read "Package cache statistics"
    and the global config's `cacheTtlOverride`.
  - **Upstream:** the official-images PR that adds the line, then the
    docker-library/meta commits (`builds.json`, keyed by build ID; a set
    `.build.resolved` means built; the label is the build's first tag), then
    the doi-janky `put-shared/light/<img>` job's last build. That job
    publishes `library/<img>` every 3 hours at a fixed minute per image (node
    :38, alpine :24, postgres :07), so it sets the ETA.

  To adopt, write the line into the tag and keep the digest:
  `FROM node:26.13.1-alpine3.24@sha256:…` (same digest as `26.13.1-alpine`).
  A global `ARG NAME=image:tag@digest` works too. Not tracked: floating
  `-alpine`, a tag without a digest, a variant after the line
  (`-alpine3.24-perl`), a `FROM` split across lines, and Debian/Ubuntu
  codenames (`-trixie`, `-noble`). Two ordering rules:
  - **Extend `:alpine` last.** `matchPackageNames` matches `packageName`, which
    a line dep shares with its image, so a preset extended after `:alpine`
    that names the image (`:node` after `:alpine`) takes it into its own group.
  - **A consumer that groups an image by name re-asserts the group last.** Its
    own `packageRules` run after every preset, so a local name-keyed group
    captures the line dep (measured on house-manager's `postgres` group: the
    crossing opened on `renovate/postgres`; #776 has since dropped that
    stage, and its re-assertion stays as a guard). End `packageRules` with
    `{ "matchDepTypes": ["alpine-line"], "groupName": "alpine line" }`.

  `test/alpine-line.mjs` covers the extraction, the lookup for each image
  shape, the group through every consumer chain, the soak and the rewrite.

- **Preset ordering is load-bearing.** Compose as: `default` → `automerge` →
  ecosystem presets → `mcp` (after `node`) → `alpine` / `home-assistant` (after
  `automerge` **and `docker`**). Renovate applies `packageRules` in order and the
  last match wins; each later preset peels its packages out of the prior
  catch-all group. Wrong order leaves packages mis-grouped (e.g. apk pins stuck
  in the generic non-major automerge bundle, or the alpine / HA base-image minor
  gate losing to `docker.json`'s "dockerfile bases" group / `automerge.json`'s
  bundle).

- **Language runtimes move as one PR, by exclusion — not by ordering.**
  `node.json`'s `toolchain-versions`, `python.json`'s `python runtime` and
  `go.json`'s `go toolchain` each group a
  runtime's Docker base image together with the manifest that pins the same
  version. `docker.json`'s `dockerfile bases` rule matches
  `matchManagers: ["dockerfile"]`, so it would otherwise re-group those base
  images out — last matching rule wins, and `:node`/`:python`/`:go` are extended
  before `:docker`. It therefore **negates** `node`, `pnpm`, `python`, `golang`, and their
  `docker.io/library/…` spellings. The negation is deliberate rather than a
  reliance on preset order: `extends` order lives in each consumer's
  `renovate.json`, and no consumer should have to know that grouping depends on
  it. The exclusion list and the two runtime rules must stay in sync — a name
  excluded in `docker.json` but missing from its runtime rule gets no group at
  all and splits exactly as before. Entries are plain strings, glob-matched with
  `.` and `/` literal, so `python-slim`, `my.registry/python`, `nodered/node-red`,
  and `docker.io/library/postgres` all still group as `dockerfile bases`.

- **Renovate, not GitHub, merges the runtime groups.** `toolchain-versions`,
  `python runtime` and `go toolchain` set `internalChecksFilter: none`, so the
  soak can't split them. Under the default `strict`, a member still soaking is
  dropped from a branch whose other members are ready. Node 26.14.0's images
  were pushed a day after its release, so `.nvmrc`/`engines` merged alone
  (house-manager #766, youth-activity-scheduler #770). doc-scanner #418 failed
  `ERR_PNPM_UNSUPPORTED_ENGINE` for 30 hours. Under `none` the PR opens early,
  and only `renovate/stability-days` holds the merge. GitHub-native auto-merge
  (`platformAutomerge`, on by default) ignores that status: it waits only for
  **required** checks, and no consumer requires it. trip-tracker #343 merged
  Python 3.15.2 two days into its 3-day soak. Renovate also arms GitHub
  auto-merge once, when the PR opens, and never disarms it. doc-scanner #418
  opened automergeable, the node image joined it a day later with
  `needs-review`, and GitHub merged it 2 minutes after that. So these three
  groups set `platformAutomerge: false`: Renovate merges them itself, deciding
  `automerge` again and reading every status on each run. The cost is that they
  land on Renovate's next run after CI passes, not the instant CI does. They
  also set `rebaseWhen: conflicted`. Renovate merges a PR only on a run that
  pushes nothing to its branch, and the default `auto` with automerge on
  resolves to `behind-base-branch`. The PRs GitHub merges right after each run
  leave these branches behind `main`, so every run rebased them, restarted
  CI, and skipped the merge (house-manager #808, youth-activity-scheduler #810,
  unifi-protect-mcp #413: green, soaked, unmerged). No consumer ruleset
  requires up-to-date branches, so a behind branch now merges as it is, and a
  real conflict still rebases. The trade-off: a red runtime PR is no longer
  re-tested when `main` moves. Re-run its CI, or tick its rebase checkbox, once
  the cause is fixed (for example, uv not yet listing a new Python patch). Every
  other group keeps the native merge. In `toolchain-versions`, `none` covers
  only Node's members. pnpm stays `strict`: it ships every 1-3 days, so under
  `none` each release would restart the branch's soak, and under `strict` it
  takes its newest soaked release instead. The Dockerfile `node` image is
  exempt from the soak, like the `python` and `golang` images: Docker Hub
  re-dates official images on every base rebuild, and `node:26.15.0-alpine3.25`
  was re-pushed two days after Node 26.15.0, which held youth-activity-scheduler
  #810 and house-manager #808 until 2026-12-12. `.nvmrc` and `engines.node` carry
  the soak, so a consumer with a Dockerfile `node` image needs one of them.
  Remaining gap: an image pushed more than 3 days after its release still
  splits. `test/merge-gates.mjs` guards all
  of this.

- **A base image in a global `ARG` works with no preset rule.** Renovate's
  `dockerfile` manager substitutes the ARG's default into the `FROM`:

  ```dockerfile
  ARG NODE_IMAGE=node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5
  FROM ${NODE_IMAGE} AS node-toolchain
  ```

  This extracts as depName `node` with the tag and digest, exactly as
  `FROM node:26.13.1-alpine@sha256:…` would, so every name-keyed rule applies
  unchanged. The image lands in `toolchain-versions` with `.nvmrc`, `engines` and
  `ARG PNPM_VERSION`, stays out of `dockerfile bases`, gets node versioning, and
  is held by the `:alpine` review gate. `alpine`, `postgres`, `mariadb`, `redis`
  and other service images behave the same way. The ARG line is the dep's
  `replaceString`, so a bump, a digest refresh or a first `pinDigest` rewrites
  that one line. `test/dockerfile-arg-from.mjs` proves all of this, and a dry
  run against the published presets proposed identical updates and branches for
  the ARG and literal forms of all five images.

  To adopt it:
  - **Declare the ARG before the first `FROM`, with a default carrying tag and
    digest.** A tag-only default is tracked too, and the first run appends the
    digest to the ARG line.
  - **Never pass that ARG as a `--build-arg` (or `build-args:`) in CI.** The
    build would then use an image Renovate doesn't track, while the PR shows the
    default being bumped and tested.
  - **Either spelling works** (`node:` or `docker.io/library/node:`). The
    extractor keeps the name as written, and every rule covers both:
    groups, `docker.json`'s `breaking` label for majors (bare `postgres` since
    #209), and node versioning. `default.json`'s node versioning rule names
    only `node`, but Renovate's built-in node docker workaround matches
    `/(?:^|/)node$/` and sets the same versioning for the qualified name.
    Prefer the bare name anyway, for consistency across the fleet.
  - **Keep literal any `FROM` that CI parses as text.** Such tooling sees
    `${NODE_IMAGE}`, not the image. doc-scanner's `ci.yml` "Compute apk closure
    cache key" step reads the last `FROM`'s second field
    (`awk '/^FROM /{img=$2} …'`) and runs `apk add --simulate` in it, so its
    runtime `FROM alpine:…` must stay literal. This repo's `apk-arch-rerun.yml`
    reads the Alpine line from a literal `FROM alpine:…` or from a global `ARG`
    default (one before the first `FROM`), so either form works for it.

  Unsupported (each one is pinned by a fixture):
  - **An ARG with no default, or an empty one** (`ARG NODE_IMAGE`,
    `ARG NODE_IMAGE=`). Renovate skips the dep (`contains-variable` /
    `invalid-value`) and tracks nothing.
  - **An ARG declared after the first `FROM`.** It is stage-scoped, and Docker
    expands it to nothing in a later `FROM`: `base name (${NODE_IMAGE}) should
    not be blank`. Renovate doesn't model ARG scope, so it still tracks the dep
    and nothing warns.
  - **A version spliced into a tag** (`ARG NODE_VERSION=26.12.1` +
    `FROM node:${NODE_VERSION}-alpine`). Renovate extracts `node:26.12.1-alpine`,
    but that string is on no line of the file. The update shows on the
    dashboard and the branch commits nothing (or fails with `update-failure` if
    the string happens to appear elsewhere, e.g. in a comment). Keep the whole
    `image:tag@digest` in one ARG.

  Also tested and fine: `FROM $NODE_IMAGE` without braces behaves the same as
  `${NODE_IMAGE}`. One ARG used by several `FROM`s yields one identical dep per
  `FROM`. They share a branch, and the bump rewrites the ARG line once.

- **Debian images: name the release, leave apt packages unpinned.** For
  images on `python:…-slim`, `node:…-trixie-slim` or
  `ghcr.io/home-assistant/base-debian` (trip-tracker, youth-activity-scheduler,
  ha-t3rminal). There is no `:debian` preset, because nothing here needs one.
  - **Name the release in the tag:** `python:3.15.3-slim-trixie`, not
    `python:3.15.3-slim`. The short tag moves to the next Debian release when
    upstream switches it, and that arrives as an automerged digest refresh. The
    named tag updates the same way otherwise and stays in the same group.
  - **A newer release shows on the Dependency Dashboard** as `Debian release`,
    from a `docker.json` customManager that reads the name in each `FROM` or
    global `ARG` tag. It appears once the release is out, not while it is
    testing. Don't tick its checkbox: the PR would change the name and keep the
    old digest, and Docker follows the digest, so the build would pass on the
    old Debian. Move by hand: change the name in every tag of the Dockerfile,
    and give each its new digest
    (`docker buildx imagetools inspect <image:tag>`). All stages move together,
    because a binary copied from a newer Debian may need a newer glibc than the
    final image has.
  - **Don't pin apt versions.** Debian's index keeps only the current build, so
    a pin breaks the build when the package is superseded, as with apk. Renovate
    can read `apt-get install curl=…` pins since it added the `deb` datasource,
    but skips them (`unknown-registry`) until a consumer sets `registryUrls`.
    Waive hadolint's DL3008 instead. Unpinned packages have their own trap: a
    cached layer keeps serving old ones until something changes its key.
    youth-activity-scheduler's `APT_CLOSURE` (a hash of the versions apt would
    install) and ha-t3rminal's `APT_REFRESH` (new on each release) do that.

- **Dual-version tags freeze their second version, except digest-pinned
  `-alpineX.Y`.** Many official images tag `<app version>-<os><os version>`:
  `postgres:18.1-alpine3.22`, `redis:8.2.3-alpine3.22`, `nginx:…-alpine3.24`,
  `ruby`/`php`/`golang` on `-alpine3.Y`, `mysql:…-oraclelinux9`,
  `mariadb:…-ubi10`, Windows `-ltsc2022`, and the Debian/Ubuntu codenames
  (`-trixie`, `-noble`) on node, redis, mongo, httpd, memcached, rust, python
  and eclipse-temurin. Docker versioning treats everything after the first `-`
  as a compatibility key that must match exactly, so the dockerfile manager
  moves only the first version: `postgres:18.1-alpine3.22` reaches
  `18.4-alpine3.22` and stops there, though `18.7-alpine3.24` exists.
  - **In a `:alpine` repo, a digest-pinned `-alpineX.Y` tag is covered:**
    `alpine.json`'s line dep moves the suffix in a reviewed `alpine line` PR
    (see "Alpine line moves" above). That works in a global ARG too.
  - **A Debian codename freezes too, but not silently:** `docker.json` puts a
    notice on the dashboard (see "Debian images" above).
  - **Everything else still freezes silently** once upstream stops publishing
    for that OS line: Ubuntu codenames, `-ubiN`, `-oraclelinuxN`, `-ltscYYYY`, a
    variant after the line (`-alpine3.24-perl`), a tag without a digest, and
    any repo that doesn't extend `:alpine`. Holding the image in an ARG changes
    none of this. A floating suffix (`-alpine`, `-slim`, or none) keeps
    updating, but the OS line then moves with a digest refresh, unreviewed.
    Where you pin one of these, move it by hand.

- **A `python runtime` PR regenerates `uv.lock` itself. Don't push to it.**
  `uv.lock` carries its own `requires-python`, so an exact `requires-python =
  "==X.Y.Z"` pin is tracked by the **native** pep621 manager. Its uv artifact
  step runs `uv lock --upgrade-package python` against the bumped pin and
  commits the result (a one-line `requires-python` change in `uv.lock`). Only
  the exact `==X.Y.Z` triple is tracked. Floor ranges, `~=`, `==3.14.*`, and
  compound specifiers are min-version metadata and are disabled. Keep
  `UV_PYTHON_DOWNLOADS=never` in the image so a pin the system Python can't
  satisfy fails the build instead of quietly falling back to a uv-managed
  interpreter.

  **The soak gates the merge, not the PR.** `minimumReleaseAge` is checked
  per dependency against its own datasource. `python-version` dates a release
  by CPython's release date. The Docker side uses Docker Hub's
  `tag_last_pushed`, and that is the *latest* push: official images are
  re-pushed under the same tag on every Debian rebuild, which restarts the
  clock (`3.15.0-slim` was dated 8 days after CPython 3.15.0). Under the default
  `internalChecksFilter: strict`, Renovate drops whichever half is still
  pending from the shared branch, so `renovate/python-runtime` opened with
  pyproject only and failed docker-build (owine/trip-tracker #282, #316). The
  group therefore sets `internalChecksFilter: none` and exempts the `python`
  image from the soak. Both halves always land on one branch at one version, and
  `renovate/stability-days` stays pending until the CPython release is 3 days
  old (7 for a major). That status blocks only **Renovate's** automerge, so the
  group also sets `platformAutomerge: false` (see "Renovate, not GitHub, merges
  the runtime groups"). Exempting the image alone
  would only flip the split: a fresh release would open a Dockerfile-only PR.
  `test/python-runtime.mjs` runs both timelines through Renovate's real filter
  and branch builder.

  One gap remains, and it closes itself. If a run lands after one registry
  lists the release but before the other does, the PR opens with one half and
  stays red until the other half joins on a later run, usually within hours.
  **Don't push a fix to it**: a human commit makes Renovate treat the branch
  as edited and stop updating it, which strands the missing half.

  If the artifact step itself fails, the PR still opens with the pyproject bump
  and an unchanged `uv.lock`. You'll see it: Renovate posts an *Artifact update
  problem* comment with uv's stderr and fails the `renovate/artifacts` check. Use
  the PR's retry checkbox once the cause is fixed. A failed install of the
  exact CPython is unlikely, because `python-version` only offers versions that
  already have a containerbase prebuild.

  What each split actually breaks:

  | Runtime | Split halves | Failure on *both* halves |
  |---------|--------------|--------------------------|
  | Node | `FROM node:X` vs `.nvmrc` + `engines.node` + `packageManager` | `ERR_PNPM_UNSUPPORTED_ENGINE` under `engineStrict`, mirrored expected/got |
  | Python | `FROM python:X` vs `requires-python = "==X.Y.Z"` + `uv.lock` | `No interpreter found for Python <old>` / the old base image can't satisfy the new pin |
  | Go | `FROM golang:X` vs go.mod's `go X.Y.Z` | the image sets `GOTOOLCHAIN=local`: `go.mod requires go >= <new> (running go <old>)`; the other way round, CI (`go-version-file: go.mod`) tests an older Go than the image ships |

  Digest pinning is unaffected either way: `pinDigests` comes from
  `default.json`'s `matchManagers: ["dockerfile", "github-actions"]` rule, and
  the runtime images' `digest`/`pinDigest` updates just group under their runtime
  name. The `dockerfile bases` group no longer lists `pinDigest` at all: it is
  extended after `automerge.json`, so naming it there won the group and parked every
  tag-to-digest conversion back on the scheduled branch. A base image's **first** digest
  pin now rides `pins` and lands immediately; every later digest **refresh** still rides
  `dockerfile bases`. In a repo that extends `:docker` but **not** the matching ecosystem
  preset, a runtime base-image bump becomes its own PR (or joins
  `automerge.json`'s non-major bundle) — self-consistent, since there is no
  manifest on the other side to disagree with it.

- **`go toolchain`: the `go` directive only moves under `bump`.** gomod reads
  `go 1.27.3` with `go-mod-directive` versioning, as the range `^1.27.3`, and
  returns a new value only under `rangeStrategy: bump`. Under the fleet's `pin`
  (or `replace`) the directive produces no update and no warning, and the group
  silently carries only the image. `go.json` forces `bump` for depType `golang`.
  It writes the full triple, so `go 1.22` becomes `go 1.27.3`.

  The soak works as it does for Python. golang-version dates a release by Go's
  release day; Docker Hub re-dates `golang:*` on every base rebuild
  (`1.27.3-alpine` was dated 2026-11-06, 18 days after Go 1.27.3). So the group
  sets `internalChecksFilter: none` and exempts the Dockerfile image from the
  soak, and `renovate/stability-days` holds the merge until the Go release has
  soaked, with `platformAutomerge: false` as for Python (see "Renovate, not GitHub,
  merges the runtime groups"). A Go **minor** gets a 7-day soak, `automerge: false` and
  `breaking`/`needs-review`. The `go` line flips GODEBUG defaults, and an
  x.y.0 is usually followed by an x.y.1 within weeks. **While that minor PR
  waits, no patch PR opens**: `separateMinorPatch` is off fleet-wide, so the
  branch always targets the newest release, and the image misses the N-1
  security releases Go ships alongside. Merge the minor promptly after review.

  Two known gaps. **Stdlib CVEs move only the `toolchain` line**: Renovate maps
  OSV's Go `stdlib` advisories onto the `toolchain` directive alone, and
  `vulnerabilityAlerts` forces them onto `security updates`, so in a repo with a
  `toolchain` line the security PR leaves the image (and the shipped binary)
  behind. Repos without a `toolchain` line get the image on the normal
  schedule. **Libraries**: a `go` directive bump raises every downstream
  module's floor. No fleet repo is a Go library; one would disable depType
  `golang` in its own config.

- **Runtime majors stay grouped.** None of the runtime rules sets
  `matchUpdateTypes`, so the group covers majors too — a runtime major has the
  same drift hazard as a patch, and both deps bump to the same version. This
  doesn't weaken the major policy: `separateMajorMinor`/`separateMultipleMajor`
  still isolate the major onto its own branch, and `default.json`'s major rule
  still applies the 7-day soak, `automerge: false`, and
  `major-update`/`needs-review`. Grouping decides who shares the branch, not how
  it's reviewed. (For Node, Python and Go, the 7 days rides the version-file
  half; the Dockerfile image is exempt, as described above.)

  **For Python the minor is the major.** CPython never ships 3 → 4, so the
  X.Y release is the one that removes deprecations and changes the ABI tag
  (`cp314` → `cp315`). `python.json` gives a `python runtime` minor the major
  treatment: `automerge: false`, a 7-day soak, and `breaking`/`needs-review`.
  Patches keep automerging. Before this, owine/trip-tracker #316 (3.14.8 →
  3.15.0) automerged with nobody looking.

- **setup-node version literals: annotate them, or use `node-version-file`.**
  Renovate's github-actions manager natively extracts `actions/setup-node`'s
  `node-version:` input (packageName `actions/node-versions`), and `node.json`
  **disables** that dep. Every setup-node literal in the fleet is annotated
  (`'24.22.0' # renovate: datasource=node-version depName=node-lts-24
  packageName=node`), so the native dep was a lane-blind duplicate of the same
  span. It went to a different branch: claude-terminal-home-assistant #432 and
  #433 bumped the same three lines. On the next LTS line it would also have
  ignored `node-lts-24`'s `<25` cap. The rule only applies under
  `.github/workflows/`, where the annotation manager runs: in a composite
  `action.yml` the native dep is the only tracker and stays on. An
  **unannotated** workflow literal is now untracked, so annotate it.

- **`python runtime` consumer checklist.** What the preset can't enforce:

  - **Dockerfile:** set `UV_PYTHON_DOWNLOADS=never` (and
    `UV_PYTHON_PREFERENCE=only-system`) in every stage that runs uv. Without it,
    a pin the base image can't satisfy silently downloads a uv-managed
    interpreter, which a non-root runtime user can't reach, instead of failing
    the build.
  - **mypy:** in an exact-pin repo, don't set `[tool.mypy] python_version`.
    mypy infers it from the interpreter it runs under, which is the pinned one,
    and a hard-coded value is a second pin Renovate doesn't bump
    (owine/trip-tracker #319). In a floor-only repo (`requires-python =
    ">=3.14"`), pinning it to the floor is correct: it checks that you don't
    use syntax newer than the floor.
  - **CI: take the interpreter from `actions/setup-python`, not from uv.**
    uv installs only the CPython builds its own release lists, so
    `uv python install` (or `uv sync` provisioning) waits for a uv release
    after python-build-standalone ships the build. uv releases have come up to
    9 days apart, longer than the 3-day patch soak. For 3.15.3, the image came
    out 2026-12-08, setup-python's build 12-09 00:44Z, and no uv release by
    12-09 15:00Z. The `python runtime` PR then fails CI with `No interpreter
    found for Python X.Y.Z in managed installations` (trip-tracker #442,
    youth-activity-scheduler #808). Since runtime groups don't rebase when
    `main` moves (see "Renovate, not GitHub, merges the runtime groups"),
    nothing re-runs it. Set CI up the way the Dockerfile is set up: job `env`
    `UV_PYTHON_PREFERENCE: only-system` and `UV_PYTHON_DOWNLOADS: never`,
    `actions/setup-python` with `python-version-file:` pointing at the file
    Renovate bumps, and no `uv python install`. For an exact `requires-python`
    that file is `pyproject.toml` (setup-python reads `==X.Y.Z` as `X.Y.Z`).
    Otherwise it is `.python-version`: a floor like `>=3.14` would resolve to
    the newest Python. `python-version-file` is not a dependency, so the pin
    lives in one place. setup-python itself rides `github-actions-setup`. One
    gap remains: a Renovate run between the image push and setup-python's build
    (about 5h for 3.15.3) still opens a red PR, and it needs one CI re-run.
    Literal versions are still tracked and ride the group, keeping their
    precision (`3.14` → `3.15`): `uv python install 3.14` / `"3.14.8"` (one
    bare version) and setup-python's `python-version:`. Lists
    (`install 3.13 3.14`), `3.14t`, `cpython@…`, matrix expressions, and
    setup-uv's `python-version:` input are not tracked.
  - **`.python-version` repos:** `python.json` reads the file's first line
    with its own manager on the `python-version` datasource, and turns
    Renovate's `pyenv` manager off. pyenv looked the version up as a Docker
    Hub tag, so it soaked on the re-pushed `tag_last_pushed` clock: CPython
    3.15.3 shipped 2026-12-08, its tag was re-pushed 12 times by 2026-12-11, and
    youth-activity-scheduler #808 stayed yellow past 2026-12-14. A two-part
    `3.15` (owine-site) was worse, since `3.15` is re-pushed on every patch
    too. Now the file soaks from CPython's release date, like `requires-python`,
    and keeps its precision (`3.15` → `3.16`, a triple stays a triple). Only
    a bare `X.Y` or `X.Y.Z` is tracked. `3.14t`, `pypy3.10`, `cpython@…`,
    `system` and later lines of a multi-version file are left alone.
  - **Never push to `renovate/python-runtime`.** Renovate then treats the
    branch as edited and stops updating it, which strands any half that hasn't
    landed yet. Use the dashboard's or the PR's retry checkbox instead.

- **`home-assistant.json` is opt-in for HA add-on repos.** It pins
  `ghcr.io/home-assistant/base` (tag + digest) and gates its `minor` bumps to
  manual review for the same reason as the alpine base image: the HA base tag
  *is* the Alpine release line, so a bump forces the `branch=vX.Y` hand-edit in
  the consumer's apk `registryUrls`. It also gives the `home-assistant/builder` action
  CalVer (`YYYY.MM.PATCH`) versioning. The Debian base image,
  `ghcr.io/home-assistant/base-debian`, is tagged `<Debian release>-YYYY.MM.PATCH`:
  Renovate raises the date and never the Debian release, which is a hand edit of
  the tag. A new year is a `major` update and waits for review. Extend it late,
  after `:docker`.

- **apk pins are never flagged abandoned.** `default.json` extends
  `config:best-practices`, which extends `abandonments:recommended`: every
  package with no release in a year lands in the dashboard's *Abandoned
  Dependencies* section. The apk datasource dates releases by the consumer's
  one pinned branch, and a stable branch rebuilds a package only for a
  security fix, so maintained packages trip it routinely (ha-hetrixtools-agent
  #8: grep, lm-sensors, nvme-cli, smartmontools on v3.24). `alpine.json` sets
  `abandonmentThreshold: null` for `matchDatasources: ["apk"]` only. `null`
  replaces the inherited `1 year` (it is what Renovate's own preset writes
  for `@types/*`). The rule must not carry `matchUpdateTypes`: abandonment is
  decided in the pre-lookup pass, before any update type exists. Moving to a
  newer Alpine line is a separate signal (the base-image review gates and
  `apk-arch-rerun.yml`). Vulnerability alerts are untouched.

- **Major apk bumps fall through to `default.json`.** `alpine.json`'s apk group
  matches only `patch`/`pin`/`digest`/`minor` (all automerged together), so a major
  bump is handled by the baseline major rule (7-day soak, `automerge: false`,
  `needs-review`). Rare in practice — `apk` versioning seldom classifies an apk
  bump as major.

- **pnpm repos that publish: set a trust policy in `pnpm-workspace.yaml`.**

  ```yaml
  trustPolicy: no-downgrade
  trustPolicyIgnoreAfter: 525600   # minutes = 365 days
  ```

  Lock file maintenance automerges (3x/week, `minimumReleaseAge: 0 days`), and
  what it moves is **transitive** versions. Renovate's soak covers only the
  direct deps it proposes, so for transitive versions nothing on the Renovate
  side checks provenance. With `no-downgrade`, `pnpm install` fails when a
  package's trust evidence drops below what its earlier releases had (e.g. a
  trusted-publisher package suddenly published from a plain token), which is
  the signature of a hijacked maintainer account. CI then fails and the lock
  file PR stops automerging until a human looks. `trustPolicyIgnoreAfter`
  exempts releases older than a year, which mostly predate provenance; without
  it, old transitive versions fail the check for having no evidence at all.
  Needs pnpm ≥ 10.27 (`trustPolicy` itself is 10.21). If one known-good
  release trips it, add it to `trustPolicyExclude` instead of loosening the
  policy. Leave `lockFileMaintenance`'s automerge and schedule as they are;
  the trust policy is the check, not a slower cadence. And don't add a pnpm-side
  `minimumReleaseAge` for the same purpose: the soak lives in Renovate, and a
  second one in pnpm strands lockfiles.
