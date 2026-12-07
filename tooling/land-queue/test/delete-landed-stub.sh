#!/usr/bin/env bash
# delete-landed-stub.sh: delete-landed.sh against a scratch bare origin (no network): a landed line's branch and its
# autofix-*, agent-imp-* and relay-autofix-* companions go, another line's branches and main stay, a missing one is no error.
set -u
DL=$(cd "$(dirname "$0")/.." && pwd)/delete-landed.sh
S=$(mktemp -d "${TMPDIR:-/tmp}/delete-landed.XXXXXX"); trap 'rm -rf "$S"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q --bare "$S/origin.git"
git init -q -b main "$S/seed" && cd "$S/seed" || exit 1
echo a >a && git add a && git commit -qm base && git remote add origin "$S/origin.git"
for b in main l-one autofix-l-one agent-imp-l-one relay-autofix-l-one l-two autofix-l-two; do git push -q origin "HEAD:refs/heads/$b"; done
heads() { git ls-remote --heads origin | sed 's|.*refs/heads/||' | sort | tr '\n' ' '; }
out=$(bash "$DL" origin l-one l-gone main)
check "prints what it deleted" '[ "$out" = "DELETED l-one autofix-l-one agent-imp-l-one relay-autofix-l-one" ]'
check "the landed line and its companions are gone, the rest stays" '[ "$(heads)" = "autofix-l-two l-two main " ]'
out=$(bash "$DL" origin l-one)
check "a line already deleted is no error and prints nothing" '[ -z "$out" ]'
out=$(bash "$DL" "$S/missing.git" l-two)
check "an unreachable remote reports and exits 0" 'echo "$out" | grep -q "^DELETE_FAILED"'
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
