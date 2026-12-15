#!/usr/bin/env bash
# delete-landed.sh <remote> <line>... — after the lander pushed these lines straight to main, delete each line's branch on
# <remote> and its companions (autofix-<line>, agent-imp-<line>, relay-autofix-<line>), like GitHub's "delete branch on
# merge" (owner, 2026-12-07). Run from a git checkout that has <remote>. A branch the remote no longer has is skipped,
# `main` is never deleted, and a failure here never changes a verdict: it prints `DELETED <names>` or `DELETE_FAILED …`.
# With DELETE_LANDED_JJ_REPO naming a jj checkout, the same names' local bookmarks there are forgotten too once the remote
# side is clean (`FORGOT <names>` or `FORGET_FAILED …`): a landed line's bookmarks otherwise stay in that repo for good.
set -uo pipefail
REMOTE=${1:?usage: delete-landed.sh <remote> <line>...}; shift
[ $# -gt 0 ] || exit 0
have=$(git ls-remote --heads "$REMOTE" 2>/dev/null | sed -n 's|^[0-9a-f]*[[:space:]]refs/heads/||p') || { echo "DELETE_FAILED ls-remote $REMOTE"; exit 0; }
names=() gone=()
for line in "$@"; do
  for b in "$line" "autofix-$line" "agent-imp-$line" "relay-autofix-$line"; do
    [ "$b" = main ] && continue
    names+=("$b")
    printf '%s\n' "$have" | grep -qxF -- "$b" && gone+=("$b")
  done
done
if [ ${#gone[@]} -gt 0 ]; then
  if git push -q "$REMOTE" --delete "${gone[@]}" 2>"${TMPDIR:-/tmp}/delete-landed.err"; then
    echo "DELETED ${gone[*]}"
  else
    echo "DELETE_FAILED ${gone[*]}: $(tail -1 "${TMPDIR:-/tmp}/delete-landed.err")"
    exit 0
  fi
fi
JJ_REPO=${DELETE_LANDED_JJ_REPO:-}
[ -n "$JJ_REPO" ] || exit 0
local_names=$(jj --no-pager --color=never -R "$JJ_REPO" --ignore-working-copy bookmark list -T 'if(!remote, name ++ "\n")' 2>"${TMPDIR:-/tmp}/delete-landed.err") || {
  echo "FORGET_FAILED bookmark list in $JJ_REPO: $(tail -1 "${TMPDIR:-/tmp}/delete-landed.err")"; exit 0; }
local=()
for b in "${names[@]}"; do printf '%s\n' "$local_names" | grep -qxF -- "$b" && local+=("exact:$b"); done
[ ${#local[@]} = 0 ] && exit 0
if jj --no-pager --color=never -R "$JJ_REPO" --ignore-working-copy bookmark forget --include-remotes "${local[@]}" 2>"${TMPDIR:-/tmp}/delete-landed.err"; then
  echo "FORGOT ${local[*]//exact:/}"
else
  echo "FORGET_FAILED ${local[*]//exact:/}: $(tail -1 "${TMPDIR:-/tmp}/delete-landed.err")"
fi
exit 0
