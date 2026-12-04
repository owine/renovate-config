# Linting

Shapes copied from owine/claude-terminal-home-assistant and owine/labelprint.

```sh
npx @kjanat/actionlint@1.17.1                             # GitHub Actions (same version as lint.yml)
npx -y @kjanat/actionlint@1.17.1
```

- Linters: `hadolint` and `yamllint`; actionlint runs through `npx @kjanat/actionlint@1.17.1` (not brew's stale 1.7.12).

Must NOT extract:

```yaml
      - uses: kjanat/actionlint@220b76cfa568e00ed8b3c476898f849a722b88e2 # v1.17.1
```

- a tag-style spelling: `@kjanat/actionlint@v1.17.1`
- a different package: `npx @kjanat/actionlint-extra@1.17.1`
