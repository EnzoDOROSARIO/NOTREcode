#!/usr/bin/env bash
# lander-crash-stub.sh [<land-git.sh>|-] [<part>...]: a lander command that dies is never an answer (2026-12-23). On a host
# out of memory the kernel takes the gate's own questions too, and an empty answer read as "nothing": no step to retry, no
# new red, no file left to run, nothing to commit. A command that died is asked once more; a second death ends the gate as
# the host's. Runs the real gates() against a fake checkout; the one replaced is `lander`, which dies $TIMES times when
# asked $CRASH and answers as ever otherwise.
# The parts share nothing, so the test runs them side by side; without one all run. One process answers the lander calls
# (warm-lander.sh).
set -u
TOOLS=$(cd "$(dirname "$0")/.." && pwd)
LG=${1:--}; [ "$LG" = - ] && LG=$TOOLS/land-git.sh
PARTS=" ${*:2} "; want() { [ "$PARTS" = "  " ] || case "$PARTS" in *" $1 "*) ;; *) return 1 ;; esac; }
export REAL_NODE; REAL_NODE=$(command -v node)
. "$TOOLS/test/warm-lander.sh"
T=$(mktemp -d) || exit 1
trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export T W=$T/work G=$T/gates
git init -q -b trunk "$W" && cd "$W" || exit 1
mkdir -p src tooling/land-queue tooling/land-shard tooling/land-line && : >src/a.test.ts && : >src/b.test.ts && : >src/a.system.test.ts
for f in tooling/land-queue/gates-main.ts tooling/land-shard/shard-unit.ts tooling/land-shard/rerun-alone.ts tooling/land-line/set-budgets.ts tooling/land-queue/gates.ts; do echo '#' >"$f"; done
git add -A && git commit -qm base && git update-ref refs/remotes/origin/main HEAD || exit 1
warm_lander_start "$T/lander" || exit 1
(warm_lander "$TOOLS/setup-lander.ts" --config "$T/conf/lander.conf" --clone "$W" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$G" --gate-logs "$T/x/logs" --test-map "$T/x/map" --known-reds "$T/x/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv") >/dev/null || exit 1
export LANDER_CONFIG=$T/conf/lander.conf
mkdir -p "$G" "$T/x/map" "$T/bin" && : >"$T/x/known-reds.txt"
fake_timeout "$T/bin" "$LG" || exit 1
# A stale generated file fails `regen --check` until `regen` rewrites it; $T/typecheck holds what the typecheck prints
# while it is red, and a run that the host killed is green the next time.
fake_command "$T/bin" node <<'EOF'
case "$*" in
  *lander-main.ts\ *) exec "$REAL_NODE" "$@" ;;
  "tooling/cache/main.ts run "*) exit 1 ;;
  --run\ regen\ --\ --check) ! grep -qs stale "$W"/*.gen.json ;;
  --run\ regen*) for f in "$W"/*.gen.json; do [ -e "$f" ] && echo '{}' >"$f"; done; exit 0 ;;
  --run\ typecheck*) [ -s "$T/typecheck" ] || exit 0; rc=1; grep -q SIGKILL "$T/typecheck" && rc=137; cat "$T/typecheck"; : >"$T/typecheck"; exit $rc ;;
  *rerun-alone.ts\ *) printf ' FAIL  src/a.test.ts > a > breaks\n' >"$3"; exit 1 ;;
  *) exit 0 ;;
esac
EOF
# The system step's rest never ends by itself: the queue's deadline cuts it.
fake_command "$T/bin" pnpm <<'EOF'
case "$*" in *--project\ system*src/a.system.test.ts*) : >"$G/landq.deadline"; exec sleep 60 ;; esac
EOF
# gate <command> <times> <shell>: gates() with a lander that dies <times> times when asked <command>, after <shell>, which
# replaces steps → RC, FAILGATE and $T/rc, the whole answer.
gate() {
  rm -f "$T/rc"; : >"$T/calls"
  CRASH=$1 TIMES=$2 SETUP=$3 PATH="$T/bin:$PATH" LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$G bash -c '
    . "$1"; . "$WARM_LANDER_TEST/warm-lander.sh"; lander_quick
    eval "real_$(declare -f lander)"
    lander() { if [ "$1" = "$CRASH" ]; then echo "$1" >>"$T/calls"; [ "$(grep -c . "$T/calls")" -gt "$TIMES" ] || return 137; fi; real_lander "$@"; }
    MEMBERS=(one); TESTS=""; REGEN=0; BUDGETS=0
    unit_tests() { echo 1 >"$G/tests.ran"; echo "unit ran"; }
    eval "$SETUP"
    gates; echo "RC=$? FAILGATE=${FAILGATE:-} REDS=${REDS:-} FAILLINE=${FAILLINE:-} GATETIME=${GATETIME:-}" >"$T/rc"' _ "$LG" >"$T/out" 2>&1 9>&-
  RC=$(sed -n 's/^RC=\([0-9]*\).*/\1/p' "$T/rc"); FAILGATE=$(sed -n 's/^RC=[0-9]* FAILGATE=\([^ ]*\).*/\1/p' "$T/rc")
  [ "${STUB_DEBUG:-0}" = 0 ] || { echo "-- $1 x$2"; cat "$T/rc" "$T/out" "$T/calls"; }
}
# died <command>: the gate is the host's, by name, and it was asked twice, never more
died() { [ "$FAILGATE" = host ] && grep -q "FAILLINE=.*lander $1 died" "$T/rc" && grep -qF "$(hostname -s)" "$T/rc" && [ "$(grep -c . "$T/calls")" = 2 ]; }

if want retry; then
killed="PlatformError: Unknown: tsrs, signal: 'SIGKILL'"
echo "$killed" >"$T/typecheck"; gate host-retry-steps 1 ''
check "a dead question which steps to retry is asked again, and the killed step gets its retry" '[ "$RC" = 0 ]'
echo "$killed" >"$T/typecheck"; gate host-retry-steps 9 ''
check "dead twice, the gate is the host's failure, not the line's red typecheck" 'died host-retry-steps'
echo "src/a.ts(1,1): error TS2322" >"$T/typecheck"; gate none 0 ''
check "a red of the line's own still refuses it" '[ "$RC" = 1 ] && [ "$FAILGATE" = typecheck ]'
fi

red='unit_tests() { echo 1 >"$G/tests.ran"; printf "⎯⎯⎯ Failed Tests 1 ⎯⎯⎯\n FAIL  src/a.test.ts > a > breaks\n\n Test Files  1 failed (1)\n"; return 1; }'
if want triage; then
gate triage-new 9 "$red"
check "a red test is not excused because the question which reds are new died" 'died triage-new'
gate triage-new 1 "$red"
check "answered the second time, the red refuses the line" '[ "$RC" = 1 ] && [ "$FAILGATE" = tests ]'
# Gate 3920 (2026-12-25): a test beside the red one stops its child on purpose, and its text is not how the step ended.
gate none 0 "${red/⎯⎯⎯ Failed/Caused by: Error: Process interrupted due to receipt of signal: \'SIGTERM\'\\n⎯⎯⎯ Failed}"
check "a red test beside a printed SIGTERM refuses the line, not the host" 'grep -q SIGTERM "$G/tests.log" && [ "$RC" = 1 ] && [ "$FAILGATE" = tests ]'
gate none 0 'unit_tests() { echo 1 >"$G/tests.ran"; bash -c "kill -9 \$\$"; }'
check "tests the kernel killed twice name the host" '[ "$FAILGATE" = host ] && grep -q "out of memory: tests was killed twice" "$T/rc"'
fi

if want known; then
# A red carried over from an earlier main excuses the line only when it was checked on this one.
for c in kr-for-main kr-unchecked kr-record; do
  printf 'main 0000 2026-12-23 10:00\nchecked src/a.test.ts\nred src/a.test.ts > a > breaks\n' >"$T/x/known-reds.txt"
  gate "$c" 9 "$red; ensure_worktree() { return 1; }"
  check "$c dead: a red of an earlier main excuses nothing" 'died "$c"'
done
fi

if want deadline; then
# The rest was cut, and a file of it had already ended red.
cut='unit_tests() { echo 1 >"$G/tests.ran"; echo "floor ran" >"$G/floor.log"; printf "src/a.test.ts\nsrc/b.test.ts\n" >"$G/extra.files"; date +%s >"$G/tests.start"; : >"$G/tests.untested"; }'
gate deadline-cut 9 "$cut"
check "a red that ended before the deadline is not lost with the question" 'died deadline-cut'
gate deadline-cut 9 TESTS=src/a.system.test.ts
check "nor one of the system step" 'died deadline-cut'
fi

if want repair; then
echo '{"stale":1}' >stale.gen.json && git add -A && git commit -qm "a stale generated file"
before=$(git rev-parse HEAD)
gate derived-commit 9 ''
check "a repair nobody committed never passes for the tree the gate pushes" 'died derived-commit && [ "$(git rev-parse HEAD)" = "$before" ]'
git reset -q --hard "$before"; gate derived-commit 1 ''
check "committed the second time, the gate passes on it" '[ "$RC" = 0 ] && [ "$(git log -1 --format=%s)" = "chore(derived): regenerate what the line left stale" ] && [ -z "$(git status --porcelain)" ]'
fi

if want rerun; then
# A test red for the generated file is run again after the repair: without the answer which file, vitest gets none and
# runs the whole project.
fake_command "$T/bin" pnpm <<'EOF'
case "$*" in "exec vitest run --maxWorkers=1"*) echo "$*" >>"$T/vitest" ;; esac
EOF
echo '{"stale":1}' >stale.gen.json && git add -A && git commit -qm "a stale generated file"
before=$(git rev-parse HEAD); own="$red; triage() { failing_ids tests \"\$G/tests.log\" >\"\$G/tests.failing\"; cp \"\$G/tests.failing\" \"\$G/tests.new\"; }; derived_owned() { :; }"
rm -f "$T/vitest"; gate derived-rerun-files 9 "$own"
check "nobody said which file to run again: the whole project does not run, the gate is the host's" 'died derived-rerun-files && [ ! -e "$T/vitest" ]'
git reset -q --hard "$before"; gate derived-rerun-files 0 "$own; lander() { [ \"\$1\" = derived-rerun-files ] || real_lander \"\$@\"; }"
check "no file to run again is no rerun: the red stays, and the gate says so" '[ "$FAILGATE" = tests ] && [ ! -e "$T/vitest" ] && grep -q "no test file to rerun after the repair" "$T/rc"'
git reset -q --hard "$before"; gate derived-rerun-files 1 "$own"
check "answered the second time, that file alone runs" '[ "$RC" = 0 ] && grep -qx "exec vitest run --maxWorkers=1 src/a.test.ts *" "$T/vitest"'
fi

if want ids; then
# These and the next part's cost a good line a refusal: the red is asked for again, or the host is named.
for c in failing-ids record-answer; do
  : >"$T/x/known-reds.txt"; gate "$c" 9 "$red"
  check "$c dead: the host is named, not the line's red" 'died "$c"'
done
fi

if want read; then
for c in kr-main-reds triage-rerun; do
  : >"$T/x/known-reds.txt"; gate "$c" 9 "$red"
  check "$c dead: the host is named, not the line's red" 'died "$c"'
done
echo "src/a.ts(1,1): error TS2322" >"$T/typecheck"; gate static-shadow-steps 9 ''
check "static-shadow-steps dead: the same for a static red" 'died static-shadow-steps'
fi

if want split; then
split='runs() { echo "$1: ${*:2}" >>"$T/ran"; : >"$G/$1.log"; }; unit_tests() { date +%s >"$G/tests.start"; FLOOR_PID=""; : >"$G/floor.early"; : >"$G/floor.log"; floor_split src/a.test.ts src/b.test.ts; floor_then_rest runs; }; TESTS=src/a.test.ts'
rm -f "$T/ran"; gate floor-split 9 "$split"
check "a selection nobody split is not one that ran" 'died floor-split'
rm -f "$T/ran"; gate floor-split 1 "$split"
check "split the second time, both halves run" '[ "$RC" = 0 ] && grep -q "src/a.test.ts" "$T/ran" && grep -q "src/b.test.ts" "$T/ran"'
gate budget-full 9 'unit_tests() { echo 1 >"$G/tests.ran"; local f; f=$(budget_full src/a.test.ts src/b.test.ts | tr "\n" " "); echo "ran $f"; }'
check "a refused selection nobody bounded is not an empty one" 'died budget-full'
fi

echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
