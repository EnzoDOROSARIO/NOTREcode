#!/bin/sh
# Runs the delegation-limits eval set on a scratch home with this checkout's `notre`, and keeps the results JSON.
# Usage: verification/evals/delegation-limits/run.sh <plans/core.json|plans/limits.json|plans/depth.json> [--dry]
# Needs the OpenCode Go key in NOTRECODE_SECRET_OPENCODE_GO_WORK (never printed), e.g.
#   NOTRECODE_SECRET_OPENCODE_GO_WORK="$(secret get opencode-go-work)" verification/evals/delegation-limits/run.sh
set -eu
repo=$(cd "$(dirname "$0")/../../.." && pwd)
plan=$(cd "$(dirname "${1:?plan file}")" && pwd)/$(basename "$1")
dry=${2:-}
# EVAL_HOME keeps the home (and its evals.results store) after the run; otherwise a temporary one is removed.
if [ -n "${EVAL_HOME:-}" ]; then home=$EVAL_HOME; mkdir -p "$home"; else home=$(mktemp -d "${TMPDIR:-/tmp}/notre-dl-evals.XXXXXX"); trap 'rm -rf "$home"' EXIT; fi
notre() { NOTRECODE_HOME="$home" node "$repo/apps/cli/src/main.ts" "$@"; }
# The tasks live in the repository's .notrecode/evals; a home's evals directory loads them without trusting the project.
ln -sfn "$repo/.notrecode/evals" "$home/evals"
# Run from the home, not the repository: a project cwd would be fingerprinted for trust on every command.
cd "$home"
notre plugins enable evals --json >/dev/null
notre config set evals.cli "{\"command\":\"node\",\"args\":[\"$repo/apps/cli/src/main.ts\"]}" --json >/dev/null
notre config set evals.accounts '[{"id":"opencode-go-work","kind":"api","provider":"opencode-go","secret":"secret:OPENCODE_GO_WORK"}]' --json >/dev/null
mkdir -p "$repo/verification/evals/delegation-limits/results"
out="$repo/verification/evals/delegation-limits/results/$(basename "$plan" .json)-$(date -u +%Y-%m-%dT%H-%M-%SZ)${dry:+-dry}.json"
notre evals estimate --input - --json < "$plan" >&2
notre evals run --input - $dry --json < "$plan" > "$out"
echo "$out"
