# Linting

Shapes follow owine/claude-terminal-home-assistant and owine/labelprint, spelled for arbitre.

```sh
uvx arbitre@3.2.0 --profile correctness                   # GitHub Actions (same version as lint.yml)
uvx arbitre@3.2.0
```

- Linters: `hadolint` and `yamllint`; arbitre runs through `uvx arbitre@3.2.0 --profile correctness` (not brew's actionlint 1.7.12).

Must NOT extract:

```yaml
      - uses: jdx/arbitre@5af0583c9b2d2fa84da88c0fa459e941abdee12b # v3.2.0
```

- an Action-style ref with a bare version: `jdx/arbitre@3.2.0`
- a tag-style spelling: `uvx arbitre@v3.2.0`
- a different package: `uvx arbitre-extra@3.2.0`
