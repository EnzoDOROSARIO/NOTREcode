#!/usr/bin/env bash
# main-check-stub.sh [<main-check.sh>]: main-check takes every location from landq.conf and says, in the log, why it
# cannot refresh the test map (2026-12-13: its git dir was a deleted thread folder, every run exited with git's own
# error and the map froze for five days). A fake ssh/scp stand in for the lander; nothing leaves this folder.
set -u
MC=${1:-$(cd "$(dirname "$0")/.." && pwd)/main-check.sh}
SETUPDIR=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q --bare "$T/origin.git"
git init -q -b main "$T/src" && git -C "$T/src" commit -q --allow-empty -m one && git -C "$T/src" push -q "$T/origin.git" main
MAIN=$(git -C "$T/src" rev-parse HEAD)
git init -q --bare "$T/push.git" && git -C "$T/push.git" remote add origin "$T/origin.git"
mkdir -p "$T/fleet" "$T/bin"
for c in ssh scp; do printf '#!/usr/bin/env bash\necho "%s $*" >>"%s/remote-calls"\nexit 1\n' "$c" "$T" >"$T/bin/$c"; chmod +x "$T/bin/$c"; done
conf() { bash "$SETUPDIR/setup-lander.sh" --queue --config "$T/landq.conf" --fleet "$T/fleet" --state "$T/state" --repo "$1" \
  --main-check "$MC" --host "lander1,ssh=lander-alias,config=/l/lander.conf" "${@:2}" >/dev/null; }
run() { (cd "$T/fleet" && PATH="$T/bin:$PATH" LANDQ_CONFIG=${1-$T/landq.conf} bash "$MC" >"$T/out" 2>&1; echo $? >"$T/rc"); }

run ""
check "no landq.conf: exit 78 naming setup-lander" '[ "$(cat "$T/rc")" = 78 ] && grep -q "setup-lander.sh --queue" "$T/out"'
conf "$T/gone-thread-folder" --main-check-wt /l/wt --main-check-out /l/out
run
check "a repo that is not a git dir says so and that the map is not refreshed" '[ "$(cat "$T/rc")" = 78 ] && grep -q "is not a git dir" "$T/out" && grep -q "NOT refreshed" "$T/out"'
conf "$T/push.git"
run
check "no main_check_wt/out names the flags that write them" '[ "$(cat "$T/rc")" = 78 ] && grep -q -- "--main-check-wt" "$T/out"'
conf "$T/push.git" --main-check-wt /l/wt --main-check-out /l/out --main-check-reserve m1
rm -f "$T/remote-calls"; run
check "a complete landq.conf checks main's tip on the lander it names" 'grep -q "main-check $MAIN" "$T/out" && grep -q "^ssh .*lander-alias" "$T/remote-calls"'
check "the run uses the worktree, out folder, reserve and lander.conf from the config" 'grep -q "W=/l/wt" "$T/remote-calls" && grep -q "O=/l/out" "$T/remote-calls" && grep -q "SHARD_RESERVE=m1" "$T/remote-calls" && grep -q "/l/lander.conf" "$T/remote-calls"'
check "a run whose output never came back leaves the map alone and the lock released" '! grep -q "test-map\|LANDER_TEST_MAP" "$T/remote-calls" && [ ! -d "$T/fleet/main-check/.lock" ]'
[ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- out"; cat "$T/out"; echo "--- calls"; cat "$T/remote-calls" 2>/dev/null; }
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
