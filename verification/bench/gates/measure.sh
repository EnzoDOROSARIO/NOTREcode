#!/bin/bash
# Wall time of each gate of this repository, one at a time, three runs each, on the tree the script runs in.
#
#   verification/bench/gates/measure.sh <label> [runs]
#
# Run it from a clean checkout of the revision you mean, then from the same tree with one file of one plugin edited. The
# numbers in README.md came from this script, one gate at a time, nothing else on the machine.
set -u
cd "$(dirname "$0")/../../.." || exit 1
label="${1:-local}"
runs="${2:-3}"

run() {
  local name="$1"
  shift
  local out="/tmp/notrecode-gate-${name//[ \/:]/_}.log"
  for index in $(seq 1 "$runs"); do
    local start end code
    start=$(date +%s%N)
    "$@" >"$out" 2>&1
    code=$?
    end=$(date +%s%N)
    printf '%s|%s|%s|%s|%s\n' "$label" "$name" "$index" "$(((end - start) / 1000000))" "$code"
  done
}

run typecheck node tooling/typecheck/main.ts
run lint node --run lint
run regen-check node --run regen -- --check
run map-check node verification/src/scratch/main.ts map --check
run features-check node --run features:check
