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
  --checkout "$T/fleet" --main-check "$MC" --host "lander1,ssh=lander-alias,config=/l/lander.conf" "${@:2}" >/dev/null; }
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
# An incomplete run names the step that ended it and retries once (2026-12-14: a bare `rc=128` refused l-landq-bg-spawn
# twice on a red main had already fixed, because the record said only "INCOMPLETE (rc=128)").
mkdir -p "$T/mcout" "$T/mcwt" "$T/bin2" "$T/fleet/main-check"
cat >"$T/bin2/ssh" <<EOF
#!/usr/bin/env bash
echo "ssh \$*" >>"$T/remote-calls"
case "\$*" in
  *remote.rc*) printf 'rc=128 reason=git worktree add failed (does the clone have that commit?)\n' >"$T/fleet/main-check/remote.rc" ;;
esac
exit 0
EOF
cat >"$T/bin2/scp" <<EOF
#!/usr/bin/env bash
echo "scp \$*" >>"$T/remote-calls"
printf 'no vitest summary here\n' >"$T/fleet/main-check/tests.log"
printf 'shard 1 never finished\n' >"$T/fleet/main-check/shards.note"
exit 0
EOF
chmod +x "$T/bin2/"*
bash "$SETUPDIR/setup-lander.sh" --queue --config "$T/landq2.conf" --fleet "$T/fleet" --state "$T/state" --repo "$T/push.git" \
  --checkout "$T/fleet" --main-check "$MC" --main-check-wt "$T/mcwt" --main-check-out "$T/mcout" --host "lander1,ssh=lander-alias,config=/l/lander.conf" >/dev/null
rm -f "$T/remote-calls" "$T/out"
(cd "$T/fleet" && PATH="$T/bin2:$PATH" LANDQ_CONFIG="$T/landq2.conf" bash "$MC" >"$T/out" 2>&1; echo $? >"$T/rc")
check "an incomplete run retries once, says which step failed, and warns loudly" 'grep -q "WARNING main-check .*INCOMPLETE (rc=128 git worktree add failed" "$T/out" && grep -q "retrying once on lander-alias" "$T/out" && grep -q "INCOMPLETE after 2 attempts" "$T/out"'
check "the retry runs the lander twice, so a transient failure gets its second chance" '[ "$(grep -c "^ssh " "$T/remote-calls")" = 2 ]'
check "a run that never completed leaves the map alone" '! grep -q "LANDER_TEST_MAP" "$T/remote-calls"'
# Without main-system/reds.txt every gate counts main's system reds as new, forever: main-check says so loudly, names the
# one run that writes the baseline, and stops saying it once the file exists (even an empty "no system reds" baseline).
check "a missing main-system/reds.txt is a loud warning naming the run that writes it" 'grep -q "WARNING main-check: no main-system/reds.txt" "$T/out" && grep -q "system-run" "$T/out"'
mkdir -p "$T/fleet/main-system"; : >"$T/fleet/main-system/reds.txt"
rm -f "$T/out"; (cd "$T/fleet" && PATH="$T/bin2:$PATH" LANDQ_CONFIG="$T/landq2.conf" bash "$MC" >"$T/out" 2>&1; echo $? >"$T/rc")
check "a baseline that exists (even with no reds) says nothing" '! grep -q "no main-system/reds.txt" "$T/out"'

[ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- out"; cat "$T/out"; echo "--- calls"; cat "$T/remote-calls" 2>/dev/null; }
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
