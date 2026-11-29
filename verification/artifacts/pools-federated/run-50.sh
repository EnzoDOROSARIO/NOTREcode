#!/usr/bin/env bash
# Evidence for plans/17 PL3: runs plugins/pools/test/federated.test.ts 50 times in one loop on a loaded box.
# One "--- run NN" line per run (exit code, wall time, the 1/5/15-minute load average before it), then that run's
# whole output with the ANSI colours stripped. The summary at the end is what README.md quotes.
# Usage: RUNS=50 verification/artifacts/pools-federated/run-50.sh
set -u -o pipefail

out=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$out/../../.." && pwd)
runs=${RUNS:-50}
log=$out/run-50.log
stamp=$(cd "$root" && git rev-parse --short HEAD)

: >"$log"
printf '# %s  host=%s  cores=%s  node=%s  head=%s  runs=%s\n' \
  "$(date -Is)" "$(uname -n)" "$(nproc)" "$(node -v)" "$stamp" "$runs" >>"$log"
printf '# load average before each run: /proc/loadavg fields 1-3\n' >>"$log"

passed=0
failed=0
slowest=0
slowest_run=0
for i in $(seq 1 "$runs"); do
  load=$(cut -d' ' -f1-3 /proc/loadavg)
  start=$(date +%s%N)
  raw=$(cd "$root" && pnpm exec vitest run plugins/pools/test/federated.test.ts 2>&1)
  code=$?
  wall=$(( ($(date +%s%N) - start) / 1000000 ))
  clean=$(printf '%s\n' "$raw" | sed -e 's/\x1b\[[0-9;]*[a-zA-Z]//g')
  printf -- '--- run %02d exit=%d wall=%dms load=%s\n' "$i" "$code" "$wall" "$load" >>"$log"
  printf '%s\n' "$clean" >>"$log"
  if [ "$code" -eq 0 ]; then
    passed=$((passed + 1))
  else
    failed=$((failed + 1))
  fi
  if [ "$wall" -gt "$slowest" ]; then
    slowest=$wall
    slowest_run=$i
  fi
done

printf -- '--- summary exit0=%d failed=%d slowest=run %02d (%dms) final-load=%s\n' \
  "$passed" "$failed" "$slowest_run" "$slowest" "$(cut -d' ' -f1-3 /proc/loadavg)" >>"$log"
printf 'pass=%d fail=%d slowest=run %d %dms\n' "$passed" "$failed" "$slowest_run" "$slowest"
