#!/usr/bin/env bash
# budget-full-stub.sh [<land-git.sh>]: a whole-project (FULL) gate gets the same recorded-seconds budget as a selection
# (2026-12-08, docs/research/landing-speed-2026-12-08.md #5). The selector refused, so the gate runs its own file list,
# but it no longer runs all 2 067 files: the line's test files and the tree guards always run, the shortest of the rest
# fill LAND_TEST_BUDGET (900 s by default), and the others are `deferred` to main-check, named in the verdict. Runs the
# real `unit_tests` against a fake checkout, a fake selector and a fake cache. Pass a path to check an older lander:
# against the pre-budget script the first cases fail.
set -u
LG=${1:-$(cd "$(dirname "$0")/.." && pwd)/land-git.sh}
SETUPDIR=$(cd "$(dirname "$0")/.." && pwd)
REAL_NODE=$(command -v node)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export W=$T/work G=$T/gates
git init -q --bare "$T/origin.git"
git init -q -b main "$W" && cd "$W" || exit 1
mkdir -p tooling/test-select tooling/cache
printf "if (arg === '--budget') {}\n" >tooling/test-select/main.ts
printf 'the tree guard\n' >tooling-guard.test.ts
git add -A && git commit -qm base && git remote add origin "$T/origin.git" && git push -q origin main
bash "$SETUPDIR/setup-lander.sh" --config "$T/conf/lander.conf" --clone "$W" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$G" --gate-logs "$T/x/logs" --test-map "$T/x/map" --known-reds "$T/x/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv" >/dev/null
export LANDER_CONFIG=$T/conf/lander.conf
mkdir -p "$G" "$T/x/map" "$T/bin"
# The whole project on the record: twelve 80 s files (960 s after the changed test's 80 s), one file over the 90 s cap,
# and one test file the line changed (always run). The tree guard has no record and counts 3 s.
{
  printf '{"projects":{"unit":{"files":{'
  for i in $(seq -w 1 12); do printf '"f%s.test.ts":{"duration":80000},' "$i"; done
  printf '"changed.test.ts":{"duration":80000},"docs/test/catalog-projection.test.ts":{"duration":296000}'
  printf '}}}}\n'
} >"$T/x/map/results.json"
printf 'tooling-guard.test.ts\n' >"$T/x/map/tree-guards.txt"
cat >"$T/bin/node" <<EOF
#!/usr/bin/env bash
# The selector refuses (a toolchain input), so the gate asks the shard or vitest for the whole project; the cache plan
# names every file as a miss.
case "\$1" in
  tooling/test-select/main.ts) printf '%s\n' '{"_tag":"Full","reason":"toolchain","paths":["packages/host/src/index.ts"]}'; exit 0 ;;
  tooling/cache/main.ts) exit 1 ;;
esac
exec "$REAL_NODE" "\$@"
EOF
cat >"$T/bin/pnpm" <<EOF
#!/usr/bin/env bash
# The unsharded full run: write down the files it was handed.
case "\$1 \$2" in "exec vitest") printf '%s\n' "\$*" >"$T/vitest-args" ;; esac
exit 0
EOF
chmod +x "$T/bin/node" "$T/bin/pnpm"
ALL="changed.test.ts tooling-guard.test.ts"
for i in $(seq -w 1 12); do ALL="$ALL f$i.test.ts"; done
ALL="$ALL docs/test/catalog-projection.test.ts"
run_gate() { # run_gate → GATERV, GATENOTE, VITESTARGS (files handed to the run)
  rm -rf "$G"/* "$T/vitest-args"
  PATH="$T/bin:$PATH" LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$G ALL_FILES="$ALL" bash -c '
    . "$1"
    MEMBERS=(one); TESTS="changed.test.ts"; REGEN=0; BUDGETS=0; BTOUCH=0; NO_SHARD=1; MAX_WORKERS=2
    planned() { printf "%s\n" $ALL_FILES; }  # the cache plan: every file needs a run
    unit_tests; echo "RC=$?" >"'"$T"'/rc"
    cat "$G/select.note" >"'"$T"'/note"' _ "$LG" >"$T/out" 2>&1
  GATERV=$(sed -n 's/^RC=//p' "$T/rc" | tail -1); GATENOTE=$(cat "$T/note" 2>/dev/null); VITESTARGS=$(cat "$T/vitest-args" 2>/dev/null)
}
run_gate
check "a full gate keeps the line's test file and the tree guards" 'grep -q "changed.test.ts" <<<"$VITESTARGS" && grep -q "tooling-guard.test.ts" <<<"$VITESTARGS"'
check "a full gate stops at the recorded-seconds budget, shortest first" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | grep -c "^f")" = 11 ]'
check "the gate names the file it deferred over the budget" 'grep -qxF "f12.test.ts 80" "$G/deferred.full"'
check "the deferred list names the file over the per-file cap" 'grep -qxF "docs/test/catalog-projection.test.ts 296" "$G/deferred.full"'
check "the note names what was deferred to main-check" 'echo "$GATENOTE" | grep -q "deferred 2 (376s recorded) to main-check over the 900s budget"'
check "the note names the file over the per-file cap" 'echo "$GATENOTE" | grep -q "slow over 90s, main-check only: docs/test/catalog-projection.test.ts"'
check "the gate passes on the files it ran" '[ "$GATERV" = 0 ]'
LAND_FILE_OVERHEAD=10 run_gate
check "each file costs LAND_FILE_OVERHEAD on top of its recorded time" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | grep -c "^f")" = 10 ]'
check "the overhead defers the files it pushed over the budget" 'grep -qxF "f11.test.ts 80" "$G/deferred.full" && grep -qxF "f12.test.ts 80" "$G/deferred.full"'
LAND_TEST_BUDGET=off run_gate
check "LAND_TEST_BUDGET=off runs the whole project" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | wc -l | tr -d " ")" = 15 ]'
check "LAND_TEST_BUDGET=off defers nothing" '[ ! -s "$G/deferred.full" ]'
LAND_TEST_BUDGET=1 run_gate
check "a tiny budget still runs the line's test file and the guards" '[ "$(grep -o "[^ ]*\.test\.ts" <<<"$VITESTARGS" | sort -u | tr "\n" " ")" = "changed.test.ts tooling-guard.test.ts " ]'
check "a tiny budget defers the twelve loose files and the slow one" 'echo "$GATENOTE" | grep -q "deferred 13 ("'
[ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- out"; cat "$T/out"; echo "--- note"; echo "$GATENOTE"; echo "--- args"; echo "$VITESTARGS"; echo "--- deferred"; cat "$G/deferred.full" 2>/dev/null; }
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
