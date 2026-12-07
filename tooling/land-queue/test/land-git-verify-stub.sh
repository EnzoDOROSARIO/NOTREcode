#!/usr/bin/env bash
# land-git-verify-stub.sh: the landing's last step leaves the verified commit to the queue host. `land()` must print
# `LANDED <token> <sha>` and one READY verdict per line, say `frames=mac-only` on a Linux lander, and never touch
# origin: a sleeping or stale lander has nothing to push with (lead, 2026-12-07).
set -u
LG=$(cd "$(dirname "$0")/.." && pwd)/land-git.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q --bare "$T/origin.git"
git init -q -b main "$T/work" && cd "$T/work" || exit 1
echo base >a.txt && git add -A && git commit -qm base && git remote add origin "$T/origin.git" && git push -q origin main
base=$(git rev-parse HEAD)
mkdir -p "$T/gates" && : >"$T/gates/tests.failing" && : >"$T/gates/system.failing" && : >"$T/gates/reds.main"
out=$(LAND_SOURCE_ONLY=1 LANDQ_TOKEN=batch-token bash -c '
  . "$1"
  stage() { MEMBERS=(one two); }
  gates() { GATETIME="gate 1m00s (install 0 tests 1s)"; TESTNOTE=""; return 0; }
  land one two' _ "$LG" 2>&1)
head=$(git rev-parse HEAD)
check "land() names the token and the verified commit" 'echo "$out" | grep -Eq "^LANDED batch-token [0-9a-f]{40}$"'
check "one READY verdict per line, naming the same sha" '[ "$(echo "$out" | grep -c "^VERDICT agent-imp-one READY (git batch of 2) $head gate")" = 1 ] && [ "$(echo "$out" | grep -c "^VERDICT agent-imp-two READY (git batch of 2) $head gate")" = 1 ]'
check "no verdict claims a push" '! echo "$out" | grep -q PUSHED'
check "origin did not move: the lander never pushed" '[ "$(git ls-remote origin refs/heads/main | cut -f1)" = "$base" ]'
if [ "$(uname -s)" != Darwin ]; then
  check "a Linux lander says the Mac-only frames were not checked" 'echo "$out" | grep -q " frames=mac-only"'
fi
[ "${STUB_DEBUG:-0}" = 1 ] && echo "$out"
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
