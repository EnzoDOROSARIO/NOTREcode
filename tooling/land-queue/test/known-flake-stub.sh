#!/usr/bin/env bash
# known-flake-stub.sh [<land-git.sh>|-] [<case>...]: a new red whose id is already in flakes.txt is a flake without the rerun (2026-12-13,
# owner cut 9: a batch lands in 5 min; the rerun cost 30-120 s inside the gate, 82 events in three days and 14 refusals
# carrying flaky>0). The rerun stays the answer for a red nobody recorded yet, for a row older than LAND_FLAKE_DAYS, and
# for a test file the line itself edited or a tree guard (floor.files); and every flake is rewritten to flakes.txt with today's line, so it still gets
# fixed or quarantined. Runs the real `triage` against a fake checkout, so the rerun stub says whether it was called.
# Pass a path to check an older lander: against the pre-cut script every "no rerun" case fails.
set -u
LG=${1:--}; [ "$LG" = - ] && LG=$(cd "$(dirname "$0")/.." && pwd)/land-git.sh
CASES=" ${*:2} "; [ "$CASES" = "  " ] && CASES=" 1 2 3 4 5 6 7 8 9 10 11 12 "
SETUPDIR=$(cd "$(dirname "$0")/.." && pwd)
export REAL_NODE; REAL_NODE=$(command -v node)
. "$SETUPDIR/test/warm-lander.sh"
T=$(mktemp -d) || exit 1; trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export W=$T/work G=$T/gates
git init -q -b main "$W" && cd "$W" || exit 1
mkdir -p apps && : >apps/flaky.test.ts && printf 'base\n' >README && git add -A && git commit -qm base
BASE_SHA=$(git rev-parse HEAD)
node "$SETUPDIR/setup-lander.ts" --config "$T/conf/lander.conf" --clone "$W" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$G" --gate-logs "$T/x/logs" --test-map "$T/x/map" --known-reds "$T/x/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv" >/dev/null
export LANDER_CONFIG=$T/conf/lander.conf
mkdir -p "$G" "$T/x/map"
warm_lander_start "$T/lander" || exit 1
FLAKES=$T/x/flakes.txt
ID='apps/flaky.test.ts > flakes under load'
# The rerun stub: RR_PASS=1 passes alone (a flake), else it fails with the same file id (a real red).
cat >"$T/rr.sh" <<EOF
#!/usr/bin/env bash
echo "\$*" >>"$T/rr.called"
red='⎯⎯⎯ Failed Tests 1 ⎯⎯⎯\n FAIL  apps/flaky.test.ts > flakes under load 42ms\n Test Files  1 failed (1)\n'
green=' ✓ |unit| apps/flaky.test.ts (1 test) 5ms\n Test Files  1 passed (1)\n'
if [ "\${RR_PASS:-1}" = host ]; then  # red alone on m1, green on the next host
  printf "\$red" >"\$2.1-m1"
  printf "\$green" | tee "\$2.2-cachyos" >"\$2"
  printf 'RERAN m1,cachyos (skip emi unreachable)\n'
  exit 0
fi
if [ "\${RR_PASS:-1}" = same ]; then  # the second try ran on m1 again
  printf "\$red" >"\$2.1-m1"
  printf "\$green" | tee "\$2.2-m1" >"\$2"
  printf 'RERAN m1,m1\n'
  exit 0
fi
if [ "\${RR_PASS:-1}" = skip ]; then  # cachyos skips the red case, so m1 tries again; another file needed cachyos after it
  printf "\$red" >"\$2.1-m1"
  printf "\$green" >"\$2.2-cachyos"
  printf "\$green" >"\$2.3-m1"
  printf ' ✓ |unit| apps/other.test.ts (1 test) 5ms\n Test Files  1 passed (1)\n' | tee "\$2.4-cachyos" >"\$2"
  printf 'RERAN m1,cachyos,m1,cachyos\n'
  exit 0
fi
if [ "\${RR_PASS:-1}" = 1 ]; then
  printf ' Test Files  1 passed (1)\n' >"\$2"
  printf 'RERAN lander\n'
  exit 0
fi
printf '⎯⎯⎯ Failed Tests 1 ⎯⎯⎯\n FAIL  %s > flakes under load 42ms\n' "\${3:-apps/flaky.test.ts}" >"\$2"
exit 1
EOF
chmod +x "$T/rr.sh"
# `triage` calls `node "$RERUN_ALONE"`: the stub rerun is a shell script, everything else goes to the real node.
mkdir -p "$T/bin"
printf '#!/usr/bin/env bash\ncase "${1:-}" in *rr.sh) exec bash "$@" ;; esac\nexec %q "$@"\n' "$(command -v node)" >"$T/bin/node"
chmod +x "$T/bin/node"
day() { date -v-"$1"d '+%F' 2>/dev/null || date -d "$1 days ago" '+%F'; }
flake_row() { printf '%s 12:00:00 line=l-old %s\n' "$1" "$ID"; }
run_triage() { # run_triage <gate> <TESTS: the line's test files and its earlier reds>; the diff is BASE_SHA..HEAD; TRIAGE_RC, TRIAGE_NOTE
  : >"$T/rr.called"
  export RR_PASS=${RR_PASS:-1}
  PATH="$T/bin:$PATH" LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$G TRIAGE_GATE=$1 TRIAGE_TESTS=$2 bash -c '
    . "$1"; . "$2"; lander_quick
    MEMBERS=(one); BASE='"$BASE_SHA"'; TESTS=$TRIAGE_TESTS; RERUN_ALONE='"$T"'/rr.sh; TESTNOTE=""
    known_reds_start() { :; }; known_reds_read() { :; }
    : >"$G/reds.main"; rm -f "$G"/tests.* "$G"/system.* "$G"/*-rerun.log.*
    if [ -n "${TRIAGE_LOG:-}" ]; then cp "$TRIAGE_LOG" "$G/$TRIAGE_GATE.log"; else
      printf "⎯⎯⎯ Failed Tests 1 ⎯⎯⎯\n FAIL  apps/flaky.test.ts > flakes under load 42ms\n" >"$G/$TRIAGE_GATE.log"
    fi
    triage "$TRIAGE_GATE"
    printf "%s\n" "$TESTNOTE" >"'"$T"'/note"
  ' _ "$LG" "$WARM_LANDER_TEST/warm-lander.sh" >"$T/out" 2>&1 9>&-
  TRIAGE_RC=$(cat "$G/tests.rc" 2>/dev/null; cat "$G/system.rc" 2>/dev/null)
  TRIAGE_NOTE=$(cat "$T/note" 2>/dev/null)
}
known_rows() { : >"$FLAKES"; flake_row "$(day 1)" >"$FLAKES"; }

# 1. A recorded flake, in a file the line did not touch: no rerun, the gate passes, the flake is rewritten for today.
case_1() {
  known_rows; run_triage tests ""
  check "a recorded flake costs no rerun" '[ ! -s "$T/rr.called" ]'
  check "a recorded flake passes the gate" '[ "$TRIAGE_RC" = 0 ]'
  check "the verdict says the flake was known, not rerun" 'echo "$TRIAGE_NOTE" | grep -q "known flake(s) in flakes.txt, no rerun"'
  check "the flake is rewritten with today's line, marked as not rerun" '[ "$(grep -c "line=known:one $ID" "$FLAKES")" = 1 ]'
  check "nothing is left as a new red" '[ ! -s "$G/tests.new" ]'
  check "the gate names the known flake as FLAKY" 'echo "$TRIAGE_NOTE" | grep -q "FLAKY 1 known in flakes.txt, not rerun"'
}

# 2. The line edited that test file: what flakes there is the line's, so the rerun stays.
case_2() {
  known_rows; run_triage tests apps/flaky.test.ts
  check "a test file the line edited still reruns" '[ -s "$T/rr.called" ] && grep -q "apps/flaky.test.ts" "$T/rr.called"'
}

# 3. A row older than LAND_FLAKE_DAYS: no record of this flake recently enough, so the rerun stays.
case_3() {
  : >"$FLAKES"; flake_row "$(day 10)" >"$FLAKES"; run_triage tests ""
  check "a flake row older than the window still reruns" '[ -s "$T/rr.called" ]'
}

# 4. A red nobody recorded: unchanged behaviour, rerun once and a second failure refuses.
case_4() {
  : >"$FLAKES"; RR_PASS=0 run_triage tests ""; RR_PASS=1
  check "an unrecorded red still reruns" '[ -s "$T/rr.called" ]'
  check "an unrecorded red that fails alone refuses" '[ "$TRIAGE_RC" != 0 ] && [ -s "$G/tests.new" ]'
}

# 5. LAND_KNOWN_FLAKES=off restores rerun-always.
case_5() {
  known_rows; LAND_KNOWN_FLAKES=off run_triage tests ""
  check "LAND_KNOWN_FLAKES=off reruns a recorded flake" '[ -s "$T/rr.called" ]'
}

# 6. The system gate reads the same log: a recorded system flake passes without a rerun.
case_6() {
  known_rows; run_triage system ""
  check "a recorded system flake costs no rerun" '[ ! -s "$T/rr.called" ] && [ "$TRIAGE_RC" = 0 ]'
}

# 7. A tree guard (the gate's floor.files) reads every file a line can change: a line that drops a linked file turns it red
# for good, so a recorded row is no proof of a flake there. It reruns, and a red that fails alone refuses.
case_7() {
  known_rows; printf 'apps/flaky.test.ts\n' >"$G/floor.files"; RR_PASS=0 run_triage tests ""; RR_PASS=1; rm -f "$G/floor.files"
  check "a recorded flake in a tree guard still reruns" '[ -s "$T/rr.called" ]'
  check "a tree guard red that fails alone refuses" '[ "$TRIAGE_RC" != 0 ] && [ -s "$G/tests.new" ]'
}

# 8. The row of an excuse is no proof: only a rerun that passed excuses the next gates.
case_8() {
  printf '%s 12:00:00 line=known:l-old %s\n' "$(day 1)" "$ID" >"$FLAKES"; run_triage tests ""
  check "a row of a flake that was not rerun excuses nothing" '[ -s "$T/rr.called" ]'
  check "the rerun that passed is recorded as proof" '[ "$(grep -c "line=one $ID" "$FLAKES")" = 1 ]'
}

# 9. Red alone on this host, green on the next (2026-12-23): not the unrelated line's red, and no flake either.
case_9() {
  : >"$FLAKES"; RR_PASS=host run_triage tests ""; RR_PASS=1
  check "a host's red passes a line that did not touch it" '[ "$TRIAGE_RC" = 0 ]'
  check "it is named with both hosts" 'echo "$TRIAGE_NOTE" | grep -q "HOST RED 1 fails alone on m1, passes on cachyos ($ID)"'
  check "it is no flake: nothing in flakes.txt" '[ ! -s "$FLAKES" ] && ! echo "$TRIAGE_NOTE" | grep -q "FLAKY"'
  check "the queue gets the whole id on a line of its own" 'grep -qxF "HOST_RED m1 cachyos $ID" "$T/out"'
  RR_PASS=host run_triage tests apps/flaky.test.ts; RR_PASS=1
  check "a red of the line's earlier refusal, in a file it did not change, is cleared too" '[ "$TRIAGE_RC" = 0 ]'
  RR_PASS=same run_triage tests ""; RR_PASS=1
  check "red, then green on the same host is a flake" '[ "$TRIAGE_RC" = 0 ] && grep -q "line=one $ID" "$FLAKES" && ! grep -q "^HOST_RED" "$T/out"'
  : >"$FLAKES"
  echo '# more' >>apps/flaky-stub.sh; git add -A; git commit -qm stub
  RR_PASS=host run_triage tests ""; RR_PASS=1
  check "the line that changed the stub its test runs is refused" '[ "$TRIAGE_RC" != 0 ] && grep -qxF "$ID" "$G/tests.new"'
  git reset -q --hard "$BASE_SHA"; echo '// more' >>apps/flaky.test.ts; git commit -qam test
  RR_PASS=host run_triage tests ""; RR_PASS=1
  check "the line that changed the file is refused" '[ "$TRIAGE_RC" != 0 ] && grep -qxF "$ID" "$G/tests.new"'
  check "the refusal says why" 'echo "$TRIAGE_NOTE" | grep -q "the line changed this file" && ! grep -q "^HOST_RED" "$T/out"'
  git reset -q --hard "$BASE_SHA"
}

# 10. The floor's own triage already named it: the step's triage does not rerun it.
case_10() {
  : >"$FLAKES"; printf '%s\n' "$ID" >"$G/floor.hostred"; run_triage tests ""; rm -f "$G/floor.hostred"
  check "a host's red the floor named is not rerun" '[ ! -s "$T/rr.called" ] && [ "$TRIAGE_RC" = 0 ]'
}

# 11. Landing 3249 (2026-12-23): three tests hit their 10 s limit on the cachyos shard, were excused as known and got three
# new rows, so the next gate would have found the excuse renewed by itself. Six gates a day apart see the same timeouts:
# the excuse ends LAND_FLAKE_DAYS after the last rerun that passed, however often it was used.
case_11() {
  local d ids=("apps/cli/test/identity.test.ts > identity > refuses with the way to turn federation on"
    "apps/cli/test/identity.test.ts > identity > with federation enabled it prints the installation did:key"
    "apps/cli/test/tui.test.ts > notre tui and cli.defaultInterface > \`notre tui\` is a command with the TUI flags")
  mkdir -p apps/cli/test; : >apps/cli/test/identity.test.ts; : >apps/cli/test/tui.test.ts
  { echo '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯'
    for d in "${ids[@]}"; do printf '\n FAIL  |unit| %s\nTestTimeoutError: Test timed out in 10000ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".\n' "$d"; done
    echo ' Test Files  2 failed (2)'; } >"$T/timeouts.log"
  proved() { for d in "${ids[@]}"; do printf '%s 03:48:04 line=l-old %s\n' "$1" "$d"; done; }
  proved "$(day 6)" >"$FLAKES"; TRIAGE_LOG=$T/timeouts.log run_triage tests ""
  check "timeouts proved to be flakes six days ago pass without a rerun" '[ ! -s "$T/rr.called" ] && [ "$TRIAGE_RC" = 0 ]'
  check "the three rows of the excuse say it was not rerun" '[ "$(grep -c "line=known:one apps/cli/test/" "$FLAKES")" = 3 ] && ! grep -q "line=one " "$FLAKES"'
  { proved "$(day 8)"; grep -v "line=l-old " "$FLAKES"; } >"$FLAKES.next"; mv "$FLAKES.next" "$FLAKES"
  TRIAGE_LOG=$T/timeouts.log run_triage tests ""
  check "two days on, the excuse did not renew itself: both files rerun" 'grep -q "apps/cli/test/identity.test.ts" "$T/rr.called" && grep -q "apps/cli/test/tui.test.ts" "$T/rr.called"'
  rm -rf apps/cli
}

# 12. A host that skips the red case is no pass: red then green on m1 is a flake, whichever host another file ended on.
case_12() {
  : >"$FLAKES"; : >apps/other.test.ts; RR_PASS=skip run_triage tests ""; RR_PASS=1; rm -f apps/other.test.ts
  check "a host that skipped the red case does not make it a host's red" '[ "$TRIAGE_RC" = 0 ] && grep -q "line=one $ID" "$FLAKES" && ! grep -q "^HOST_RED" "$T/out"'
}

for n in $CASES; do "case_$n"; done

[ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- out"; cat "$T/out"; echo "--- note"; cat "$T/note"; echo "--- flakes"; cat "$FLAKES"; }
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
