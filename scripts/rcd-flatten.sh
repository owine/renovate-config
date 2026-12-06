#!/usr/bin/env bash
# owine/renovate-config scripts/rcd-flatten.sh
#
# Local debugging aid for the `rcd` MCP server (.mcp.json), not a CI step and
# not copied to consumers. rcd's run_config fetches every `github>` preset
# unauthenticated and hits GitHub's 403 rate limit within a few runs, so this
# inlines the presets from THIS checkout instead: the output needs no fetch,
# and it reflects your working tree (an unmerged edit), not `main`.
#
# Usage: scripts/rcd-flatten.sh [-r] PRESET[,PRESET...] [CONSUMER.json]
#   PRESET         preset file names without `.json`, in the consumer's
#                  `extends` order, e.g. default,automerge,node,docker
#   CONSUMER.json  optional: the consumer's own renovate.json, merged last
#   -r             rules only: drop `customManagers` (smaller output, for
#                  questions about which packageRules match a dependency)
#
# Pass the printed JSON to rcd's run_config as the config text.
#
# Merges the way Renovate's mergeChildConfig does: `packageRules` and
# `customManagers` concatenate, objects merge, scalars replace. Built-in
# `extends` (docker:enableMajor, …) are kept in first-seen order, since they
# need no fetch; `owine/renovate-config` extends are dropped, because they are
# the presets inlined here. Every `description` is stripped: it changes no
# behavior and dominates the size. Known approximation: hoisted built-in
# extends apply before every inlined preset, not at their original position.
set -euo pipefail

usage() { sed -n '/^# Usage:/,/^# Pass the printed/p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

rules_only=false
while getopts r opt; do
  case $opt in
    r) rules_only=true ;;
    *) usage ;;
  esac
done
shift $((OPTIND - 1))
[ $# -ge 1 ] && [ $# -le 2 ] || usage

repo=$(cd "$(dirname "$0")/.." && pwd)
IFS=, read -ra presets <<< "$1"
files=()
for p in "${presets[@]}"; do
  f="$repo/$p.json"
  [ -f "$f" ] || { echo "rcd-flatten: no preset $f" >&2; exit 2; }
  files+=("$f")
done
if [ $# -eq 2 ]; then
  [ -f "$2" ] || { echo "rcd-flatten: no consumer config $2" >&2; exit 2; }
  files+=("$2")
fi

jq -s -c --argjson rulesOnly "$rules_only" '
  def strip: del(.description, ."$schema")
    | (if .packageRules then .packageRules |= map(del(.description)) else . end)
    | (if .customManagers then .customManagers |= map(del(.description)) else . end);
  reduce (.[] | strip) as $p ({};
    reduce ($p | to_entries[]) as $e (.;
      if $e.key == "extends" then
        .extends = ((.extends // []) + ($e.value | map(select(test("owine/renovate-config") | not))))
        | .extends |= reduce .[] as $x ([]; if any(.[]; . == $x) then . else . + [$x] end)
      elif ($e.key == "packageRules" or $e.key == "customManagers") then
        .[$e.key] = ((.[$e.key] // []) + $e.value)
      elif ($e.value | type) == "object" and ((.[$e.key] // null) | type) == "object" then
        .[$e.key] = (.[$e.key] * $e.value)
      else .[$e.key] = $e.value end))
  | if $rulesOnly then del(.customManagers) else . end' "${files[@]}"
