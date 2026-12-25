#!/usr/bin/env bash
# `jj workspace add` fails with "Could not delete empty packed refs" when the repository has no
# packed-refs file and another process holds packed-refs.lock at the moment jj deletes a ref.
# To hit that moment every time, jj runs git through a wrapper: right after `git worktree add`
# it creates the lock, and a background process removes it HOLD seconds later.
#   HOLD=0.3  0 leaves the lock out (control)
#   PACKED=1  packs one ref first, so that packed-refs exists (control)
#   JJ=<path> another jj
set -eu
jj=${JJ:-jj} packed=${PACKED:-0}
export HOLD=${HOLD:-0.3} REAL_GIT; REAL_GIT=$(command -v git)
export JJ_CONFIG=/dev/null JJ_USER=Test JJ_EMAIL=test@example.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
top=$(mktemp -d); top=$(cd "$top" && pwd -P); trap 'rm -rf "$top"' EXIT
export LOCK=$top/repo/.git/packed-refs.lock
cd "$top"
if "$jj" root >/dev/null 2>&1; then echo "inside a repository: stop"; exit 9; fi

cat > git-wrapper <<'W'
#!/bin/sh
"$REAL_GIT" "$@"; rc=$?
case " $* " in *" worktree add "*)
  if [ "$HOLD" != 0 ]; then : > "$LOCK"; (sleep "$HOLD"; rm -f "$LOCK") >/dev/null 2>&1 </dev/null & fi ;;
esac
exit $rc
W
chmod +x git-wrapper

"$jj" --quiet git init --colocate repo; cd repo
[ "$("$jj" root)" = "$top/repo" ] || exit 9
"$jj" --quiet commit -m first
"$jj" --quiet bookmark create topic -r @-
if [ "$packed" = 1 ]; then git pack-refs --include refs/heads/topic; fi

rc=0
"$jj" --config "git.executable-path='$top/git-wrapper'" workspace add -r @- ../second || rc=$?
echo "hold=$HOLD packed=$packed: exit code $rc"
