#!/usr/bin/env bash
# retake-main.sh: retake on main every capture group `node --run captures:check` calls stale, and push the pictures and
# stamps as one follow-up commit, fast-forward only. landq.sh starts it after each push (`retake_main=` in landq.conf).
#
# Lines do not retake for main: a capture conflict takes main's side and drops the line's stamps
# (tooling/land-line/classify.ts `capture`), and a line that changed a view without retaking lands with that group
# stale. This job is what makes both fresh again, so neither refuses a line.
#
# The commit is pushed without a gate, so it holds captures and stamps only (classify.ts `capture`): anything else a
# retake wrote is discarded and named. One run at a time; a push while it runs leaves a .pending mark and the loop takes
# the newest main next. A push that loses the race to the queue retakes again on the new main.
#
#   RETAKE_MAIN_WORKTREE  required: a git clone of the repository this job owns (never an agent's checkout), with origin
#   RETAKE_MAIN_STATE     the lock, pending mark, last retaken sha and failed groups; defaults to <worktree>.retake-state
#   RETAKE_MAIN_BACKOFF   seconds a group whose retake failed is skipped (21600): a broken scene must not cost every push
set -uo pipefail
WT=${RETAKE_MAIN_WORKTREE:?set RETAKE_MAIN_WORKTREE to a clone this job owns: git clone <origin> <dir>}
ST=${RETAKE_MAIN_STATE:-$WT.retake-state}
BACKOFF=${RETAKE_MAIN_BACKOFF:-21600}
[ -d "$WT/.git" ] || { echo "retake-main: $WT is not a git clone: git clone <origin> $WT" >&2; exit 78; }
mkdir -p "$ST" && touch "$ST/.pending"
mkdir "$ST/.lock" 2>/dev/null || exit 0
trap 'rmdir "$ST/.lock"' EXIT
cd "$WT" || exit 1

retake() { # retake <group>: the command captures:check names for one panel or scene group
  case $1 in
    panel:*) NOTRECODE_SCREENSHOTS=1 timeout 900 node --run proofs:generate -- --group "$1" ;;
    scene:*)
      NOTRECODE_SCREENSHOTS=1 NOTRECODE_SCENE_PLUGINS="${1#scene:}" timeout 900 \
        pnpm exec vitest run --project system apps/web/test/scene-captures.system.test.ts -t 'opens every scene' ;;
    *) return 1 ;;
  esac
}

while [ -e "$ST/.pending" ]; do
  rm -f "$ST/.pending"
  git fetch -q origin main || { echo "retake-main: cannot fetch origin"; exit 1; }
  sha=$(git rev-parse origin/main)
  [ "$(cat "$ST/last-sha" 2>/dev/null)" = "$sha" ] && continue
  echo "=== $(date '+%F %T') retake-main ${sha:0:12}"
  git checkout -q -f --detach "$sha" && git clean -fdq -e node_modules || exit 1
  pnpm install --frozen-lockfile --prefer-offline >/dev/null 2>&1 || { echo "retake-main: pnpm install failed on ${sha:0:12}"; exit 1; }
  out=$(timeout 900 node --run captures:check 2>&1)
  case "$out" in *"every committed capture"*) echo "fresh"; echo "$sha" >"$ST/last-sha"; continue ;; esac
  groups=$(echo "$out" | sed -nE 's/^✗ ((panel|scene):[A-Za-z0-9._-]+):.*/\1/p')
  retaken="" failed=""
  now=$(date +%s)
  for g in $groups; do
    at=$(awk -v g="$g" '$1==g{print $2}' "$ST/failed" 2>/dev/null | tail -1)
    if [ -n "$at" ] && [ $((now - at)) -lt "$BACKOFF" ]; then echo "retake-main: $g failed at $(date -r "$at" '+%T' 2>/dev/null || echo "$at"), skipped"; continue; fi
    if retake "$g" >"$ST/retake-${g/:/.}.log" 2>&1; then retaken="$retaken $g"; else failed="$failed $g"; echo "$g $now" >>"$ST/failed"; fi
  done
  [ -n "$failed" ] && echo "retake-main: could not retake$failed (logs: $ST/retake-<group>.log); retried after ${BACKOFF}s"
  keep="" drop=""
  for f in $(git status --porcelain --untracked-files=all | cut -c4-); do
    case $(node tooling/land-line/classify.ts "$f") in capture) keep="$keep $f" ;; *) drop="$drop $f" ;; esac
  done
  [ -n "$drop" ] && echo "retake-main: not pushing files outside the captures:$drop"
  if [ -z "$keep" ]; then echo "$sha" >"$ST/last-sha"; continue; fi
  # shellcheck disable=SC2086 # $keep is a list of repository paths without spaces
  git add -A -- $keep && git commit -q -m "test(web): retake${retaken:- stale captures} on main" \
    -m "retake-main.sh retook the capture groups captures:check called stale after a push, on main itself, so a line never retakes or refuses for them." \
    -m "Changelog: none" || exit 1
  if node tooling/land-queue/publish.ts --repo "$WT" --expect "$sha" --candidate HEAD; then
    echo "pushed $(git rev-parse --short=12 HEAD):$retaken"
    git rev-parse HEAD >"$ST/last-sha"
  else
    echo "retake-main: not published (the tip moved or origin refused); retaking on the new main"
    touch "$ST/.pending"
  fi
done
