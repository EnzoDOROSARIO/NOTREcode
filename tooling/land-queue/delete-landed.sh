#!/usr/bin/env bash
# delete-landed.sh <remote> <line>... — after the lander pushed these lines straight to main, delete each line's branch on
# <remote> and its companions (autofix-<line>, agent-imp-<line>, relay-autofix-<line>), like GitHub's "delete branch on
# merge" (owner, 2026-12-07). Run from a git checkout that has <remote>. A branch the remote no longer has is skipped,
# `main` is never deleted, and a failure here never changes a verdict: it prints `DELETED <names>` or `DELETE_FAILED …`.
set -uo pipefail
REMOTE=${1:?usage: delete-landed.sh <remote> <line>...}; shift
[ $# -gt 0 ] || exit 0
have=$(git ls-remote --heads "$REMOTE" 2>/dev/null | sed -n 's|^[0-9a-f]*[[:space:]]refs/heads/||p') || { echo "DELETE_FAILED ls-remote $REMOTE"; exit 0; }
gone=()
for line in "$@"; do
  for b in "$line" "autofix-$line" "agent-imp-$line" "relay-autofix-$line"; do
    [ "$b" = main ] && continue
    printf '%s\n' "$have" | grep -qxF -- "$b" && gone+=("$b")
  done
done
[ ${#gone[@]} = 0 ] && exit 0
if git push -q "$REMOTE" --delete "${gone[@]}" 2>"${TMPDIR:-/tmp}/delete-landed.err"; then
  echo "DELETED ${gone[*]}"
else
  echo "DELETE_FAILED ${gone[*]}: $(tail -1 "${TMPDIR:-/tmp}/delete-landed.err")"
fi
exit 0
