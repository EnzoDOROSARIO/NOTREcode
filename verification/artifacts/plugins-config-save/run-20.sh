#!/usr/bin/env bash
# J19 evidence runner: the plugin-config-save case of apps/web/test/plugins.system.test.ts, twenty times, under CPU
# contention, recording whether each run passed and how long the case took.
#
#   ./run-20.sh [iterations] [cpus] [name] [vitest arguments…]
#
# `name` labels the run set (`runs-<name>.tsv`, `runs/<name>-<i>.log`), so a second set with a different deadline can sit
# next to the first without overwriting it.
#
# stress-ng comes from `comma` (nix), so nothing is installed globally; only the stress-ng process this script starts is
# stopped, by its own PID. Every run is one real dev process (Vite + runtime + SQLite) and one Chromium, so a skip
# (no Chromium) counts as a failed run: the summary fails the script.
set -uo pipefail

iterations=${1:-20}
cpus=${2:-8}
name=${3:-20x}
shift $(( $# < 3 ? $# : 3 ))
extra=("$@")
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
file=apps/web/test/plugins.system.test.ts
logs="$here/runs"
results="$here/runs-$name.tsv"

mkdir -p "$logs"
: >"$results"
printf 'iteration\texit\twallMs\ttestMs\tresult\n' >>"$results"

stress_pid=''
stop_stress() {
  [ -z "$stress_pid" ] && return
  kill -TERM "$stress_pid" 2>/dev/null
  wait "$stress_pid" 2>/dev/null
  # The children of the process this script started, never a process matched by name.
  for child in $(pgrep -P "$stress_pid" 2>/dev/null); do kill -TERM "$child" 2>/dev/null; done
  stress_pid=''
}
trap 'stop_stress' EXIT INT TERM

now_ms() { date +%s%N | cut -c1-13; }

echo "stress-ng --cpu $cpus on $(nproc) cpus, $iterations iterations of $file ${extra[*]:-}"
comma stress-ng --cpu "$cpus" --timeout 0 --quiet &
stress_pid=$!
# Wait for the workers themselves, not for a fixed delay: a stressed run that starts before the load is real proves
# nothing.
for _ in $(seq 1 300); do
  [ "$(pgrep -P "$stress_pid" 2>/dev/null | wc -l)" -ge "$cpus" ] && break
  sleep 0.2
done
workers=$(pgrep -P "$stress_pid" 2>/dev/null | wc -l)
echo "stress-ng pid $stress_pid with $workers workers; load average $(cut -d' ' -f1-3 /proc/loadavg)"

failed=0
for iteration in $(seq 1 "$iterations"); do
  log="$logs/$name-$iteration.log"
  json="$logs/$name-$iteration.json"
  started=$(now_ms)
  ( cd "$repo" && pnpm exec vitest run "$file" --reporter=default --reporter=json --outputFile="$json" "${extra[@]}" ) >"$log" 2>&1
  exit_code=$?
  wall=$(( $(now_ms) - started ))
  test_ms=$(node -e '
    const report = require(process.argv[1]);
    const result = report.testResults?.[0]?.assertionResults?.[0];
    console.log(result ? Math.round(result.duration) : 0);
  ' "$json" 2>/dev/null || echo 0)
  result=passed
  [ "$exit_code" -ne 0 ] && result=failed && failed=$((failed + 1))
  # A run that skipped the case proves nothing: vitest reports no assertion result then.
  [ "$test_ms" -eq 0 ] && result=skipped && failed=$((failed + 1))
  printf '%s\t%s\t%s\t%s\t%s\n' "$iteration" "$exit_code" "$wall" "$test_ms" "$result" >>"$results"
  printf 'run %2d/%d  %-7s  case %s ms  wall %s ms\n' "$iteration" "$iterations" "$result" "$test_ms" "$wall"
done

stop_stress
# Nothing of ours may survive the run.
linger=$(pgrep -P "$stress_pid" 2>/dev/null | wc -l)
echo "stress-ng stopped; $linger workers left"

node -e '
  const rows = require("fs")
    .readFileSync(process.argv[1], "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map(line => line.split("\t"));
  const durations = rows.map(row => Number(row[3])).sort((a, b) => a - b);
  const passed = rows.filter(row => row[4] === "passed").length;
  console.log(JSON.stringify({
    runs: rows.length,
    passed,
    failed: rows.length - passed,
    passRate: `${passed}/${rows.length}`,
    fastestCaseMs: durations[0],
    medianCaseMs: durations[Math.floor(durations.length / 2)],
    slowestCaseMs: durations[durations.length - 1],
  }));
' "$results"

echo "pass rate $(( iterations - failed ))/$iterations"
[ "$failed" -eq 0 ]
