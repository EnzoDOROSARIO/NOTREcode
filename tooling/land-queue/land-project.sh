#!/usr/bin/env bash
# land-project.sh <branch>... — the land command of a repository that is not NOTREcode: git and the project's own checks,
# nothing else. Runs ON A LANDER (macOS or Linux) and prints what land-git.sh prints, so one consumer reads both
# (`landq.conf`: `host <name>,config=<lander.conf>,cmd=bash <path>/land-project.sh`). It replays each branch's own
# commits onto origin's base branch in the gate worktree, runs LANDER_CHECKS once over the whole stack, leaves the
# verified commit in the clone as branch `_lander` and prints `LANDED <token> <sha>`; the queue host fetches that commit
# and pushes. A red stack of several branches is split in halves until the culprit stands alone. It never pushes.
#
# lander.conf (setup-lander.ts --checks): LANDER_CLONE (a git clone of the repository), LANDER_WT (the gate worktree,
# made here when missing), LANDER_GATES (this gate's scratch folder), LANDER_GATE_LOGS (kept logs), LANDER_CHECKS (one
# shell command, run in the worktree, e.g. `npm ci && npm test`), and optionally LANDER_PATH.
# The checks' exit code decides: 0 lands, 75 says this host is at fault (the queue requeues the lines), anything else is
# a red. Ignored files such as node_modules stay between two gates; everything else is cleaned.
set -uo pipefail

host_failed() { # host_failed <why> <branch>...: one verdict per line, so the queue requeues them
  local why=$1 b; shift
  echo "land-project: $why" >&2
  for b in "$@"; do echo "VERDICT agent-imp-$b HOST_FAILED $why"; done
}
[ $# -gt 0 ] || { echo "land-project: no branch given: land-project.sh <branch>..." >&2; exit 64; }
CONFIG_WHY=""
if [ -z "${LANDER_CONFIG:-}" ]; then CONFIG_WHY="LANDER_CONFIG is not set: write this host's lander.conf with tooling/land-queue/setup-lander.ts --checks and pass LANDER_CONFIG=<path>"
elif [ ! -f "$LANDER_CONFIG" ]; then CONFIG_WHY="$LANDER_CONFIG does not exist: write it with tooling/land-queue/setup-lander.ts --checks"
else
  . "$LANDER_CONFIG"
  for k in LANDER_CLONE LANDER_WT LANDER_GATES LANDER_GATE_LOGS LANDER_CHECKS; do
    [ -n "${!k:-}" ] || { CONFIG_WHY="$LANDER_CONFIG has no $k: rerun tooling/land-queue/setup-lander.ts --checks"; break; }
  done
fi
if [ -n "$CONFIG_WHY" ]; then host_failed "missing-config: $CONFIG_WHY" "$@"; exit 78; fi
[ -n "${LANDER_PATH:-}" ] && export PATH=$LANDER_PATH:$PATH
R=$LANDER_CLONE W=$LANDER_WT G=$LANDER_GATES
# The queue names the branch it lands on (`base=` in landq.conf), so the two hosts cannot disagree on it.
BASE=origin/${LANDQ_BASE:-main}
TOKEN=${LANDQ_TOKEN:-direct}
LOG=$G/checks.log
MEMBERS=() LANDED_SHA=""

# The gate worktree belongs to this clone, or nothing in it is touched: every stage resets and cleans it.
worktree() {
  if [ ! -e "$W" ]; then
    git -C "$R" worktree prune
    mkdir -p "$(dirname "$W")" && git -C "$R" worktree add -q --detach "$W" "$BASE" >"$G/worktree.log" 2>&1
    return
  fi
  local own clone
  own=$(cd "$W" 2>/dev/null && cd "$(git rev-parse --git-common-dir 2>/dev/null)" 2>/dev/null && pwd -P) || return 1
  clone=$(cd "$R" && cd "$(git rev-parse --git-common-dir)" && pwd -P) || return 1
  [ "$own" = "$clone" ] && [ "$(cd "$W" && git rev-parse --show-toplevel)" = "$(cd "$W" && pwd -P)" ] \
    && [ "$(cd "$W" && git rev-parse --git-dir)" != "$(cd "$W" && git rev-parse --git-common-dir)" ]
}

# Each conflicted file with the staged lines that changed it too, or the last commit of the base that did.
conflict_peers() { # conflict_peers <branch> <file>...
  local b=$1 f m who fork; shift
  fork=$(git merge-base "$BASE" "origin/$b")
  for f in "$@"; do
    who=""
    for m in ${MEMBERS[@]+"${MEMBERS[@]}"}; do git diff --name-only "$BASE...origin/$m" -- "$f" | grep -q . && who="$who${who:+,}$m"; done
    [ -n "$who" ] || who="main $(git log -1 --format=%h "$fork..$BASE" -- "$f")"
    printf '%s (with %s) ' "$f" "$who"
  done
}

# The ref a branch's own commits start after: the nearest staged line it was built on, else the base branch.
stacked_on() {
  local m n near=$BASE least=""
  for m in ${MEMBERS[@]+"${MEMBERS[@]}"}; do
    git merge-base --is-ancestor "origin/$1" "origin/$m" && { echo "origin/$1"; return; }
    git merge-base --is-ancestor "origin/$m" "origin/$1" || continue
    n=$(git rev-list --count "origin/$m..origin/$1")
    [ -n "$least" ] && [ "$n" -ge "$least" ] || { least=$n near=origin/$m; }
  done
  echo "$near"
}

stage() { # stage <branch>...: sets MEMBERS; prints the verdict of each line it leaves out
  local b files peers kind before
  MEMBERS=()
  git -C "$R" fetch -q --prune origin || { host_failed "cannot fetch origin in $R" "$@"; return; }
  git -C "$R" rev-parse -q --verify "$BASE" >/dev/null || { host_failed "origin has no ${BASE#origin/}: name the branch this queue lands on with base= in landq.conf" "$@"; return; }
  worktree || { host_failed "LANDER_WT $W is not a worktree of $R: remove it, or name another folder with setup-lander.ts --wt" "$@"; return; }
  cd "$W" || { host_failed "cannot enter $W" "$@"; return; }
  git rebase --abort >/dev/null 2>&1
  { git checkout -q -f -B _lander "$BASE" && git clean -qfd; } 2>"$G/stage.log" || { host_failed "$W cannot be reset: $(head -1 "$G/stage.log" | cut -c1-160)" "$@"; return; }
  for b in "$@"; do
    git rev-parse -q --verify "origin/$b" >/dev/null || { echo "VERDICT agent-imp-$b NOT_PUSHED no origin/$b"; continue; }
    [ "$(git rev-list --count "$BASE..origin/$b")" != 0 ] || { echo "VERDICT agent-imp-$b NO_TIP agent-imp-$b (already on main)"; continue; }
    before=$(git rev-parse _lander)
    if git rebase -q --onto _lander "$(stacked_on "$b")" "origin/$b" >"$G/stage.log" 2>&1; then
      git checkout -q -B _lander HEAD
      # Every commit was already there under another id: nothing to check, nothing to push.
      [ "$(git rev-parse _lander)" != "$before" ] || [ -n "$(git rev-list -1 "$BASE..$before")" ] || { echo "VERDICT agent-imp-$b NO_TIP agent-imp-$b (already on main)"; continue; }
      MEMBERS+=("$b")
      continue
    fi
    files=$(git diff --name-only --diff-filter=U)
    git rebase --abort >/dev/null 2>&1
    git checkout -q -f -B _lander "$before"
    # No conflicted file: git itself failed (no committer name, a full disk), which says nothing about the line.
    [ -n "$files" ] || { host_failed "git could not replay $b: $(grep -m1 . "$G/stage.log" | cut -c1-160)" "$b"; continue; }
    IFS=$'\n' read -r -d '' -a conflicted <<<"$files"
    peers=$(conflict_peers "$b" "${conflicted[@]}") kind=CONFLICTS
    # Every file clashes only with lines staged before it: the queue stages it again once they landed.
    [[ $peers != *"(with main "* ]] && kind=PEER_CONFLICT
    echo "VERDICT agent-imp-$b $kind $(cut -c1-300 <<<"$peers")"
  done
}

plain() { sed $'s/\x1b\\[[0-9;?]*[A-Za-z]//g' "$1" | tr '\t\r' '  '; }

# The line a person reads first: the first one that says error or failed, else the last one printed.
first_red() {
  local line
  line=$(plain "$LOG" | grep -m1 -iE '(^|[^a-z0-9])(error|errors|fail|failed|failure|not ok|panic|✗|✖|×)([^a-z0-9]|$)') || line=$(plain "$LOG" | grep . | tail -1)
  sed -e 's/^ *//' <<<"${line:-the checks printed nothing}" | cut -c1-200
}

keep_logs() { # keep_logs <suffix>: names the folder it wrote; a week of refusals and a day of the rest stay
  local a
  a=$LANDER_GATE_LOGS/$(date +%Y%m%d-%H%M%S)-${MEMBERS[0]//\//-}$1
  mkdir -p "$a" && cp "$LOG" "$a/" && printf '%s\n' "${MEMBERS[@]}" >"$a/members"
  find "$LANDER_GATE_LOGS" -mindepth 1 -maxdepth 1 -type d -name '20*-*' -mtime +7 -exec rm -rf {} + 2>/dev/null
  find "$LANDER_GATE_LOGS" -mindepth 1 -maxdepth 1 -type d \( -name '20*-ready' -o -name '20*-batch' -o -name '20*-host' \) -mmin +1440 -exec rm -rf {} + 2>/dev/null
  echo "$a"
}

# A half staged before the green half in front of it is on origin would be checked without it, and its push refused.
await_pushed() {
  local sha=$1 until=$(($(date +%s) + ${LAND_PUSH_WAIT:-0}))
  [ -n "$sha" ] || return 0
  while [ "$(date +%s)" -lt "$until" ]; do
    if git -C "$R" fetch -q origin 2>/dev/null; then
      git -C "$R" merge-base --is-ancestor "$sha" "$BASE" && return 0
      git -C "$R" merge-base --is-ancestor "$BASE" "$sha" || return 0
    fi
    sleep "${LAND_PUSH_POLL:-1}"
  done
}

land() { # land <branch>...
  local sha started seconds took rc b first logs half ms
  LANDED_SHA=""
  stage "$@"
  [ ${#MEMBERS[@]} -gt 0 ] || return 0
  sha=$(git rev-parse _lander) started=$(date +%s)
  echo "=== $(date '+%F %T') checks on ${#MEMBERS[@]} line(s) at $sha: ${MEMBERS[*]}"
  # Without the token: what the project prints can never read as this gate's own LANDED line.
  (cd "$W" && exec env -u LANDQ_TOKEN bash -c "$LANDER_CHECKS") >"$LOG" 2>&1 </dev/null
  rc=$? seconds=$(($(date +%s) - started))
  took="gate $((seconds / 60))m$(printf %02d $((seconds % 60)))s"
  # A finished gate starts the next half's budget on the queue host; a split batch's own is its BATCH_FAILED line.
  [ $rc != 0 ] && [ $rc != 75 ] && [ ${#MEMBERS[@]} -gt 1 ] || echo "GATE_DONE $sha rc=$rc $took"
  if [ $rc = 0 ]; then
    git checkout -q -f -B _lander "$sha"
    keep_logs -ready >/dev/null
    echo "LANDED $TOKEN $sha"
    for b in "${MEMBERS[@]}"; do echo "VERDICT agent-imp-$b READY (git batch of ${#MEMBERS[@]}) $sha $took"; done
    LANDED_SHA=$sha
    return 0
  fi
  first=$(first_red)
  # Marked, so that no line of the project's output reads as a verdict.
  plain "$LOG" | tail -40 | sed 's/^/| /'
  if [ $rc = 75 ]; then
    keep_logs -host >/dev/null
    for b in "${MEMBERS[@]}"; do echo "VERDICT agent-imp-$b HOST_FAILED the checks ended with 75, this host's fault: $first $took"; done
    return 0
  fi
  if [ ${#MEMBERS[@]} = 1 ]; then
    logs=$(keep_logs "")
    b=${MEMBERS[0]}
    echo "VERDICT agent-imp-$b NOT_PUSHED agent-imp-$b ${BISECT_FROM:+culprit-of-batch=$BISECT_FROM }gate=checks first=$first $took log=$logs/checks.log repro=$sha $LANDER_CHECKS"
    return 0
  fi
  keep_logs -batch >/dev/null
  ms=("${MEMBERS[@]}") half=$((${#MEMBERS[@]} / 2))
  BISECT_FROM=${BISECT_FROM:-${#ms[@]}}
  echo "BATCH_FAILED gate=checks $first; bisecting ${#ms[@]} into ${half}+$((${#ms[@]} - half))"
  land "${ms[@]:0:$half}"
  await_pushed "$LANDED_SHA"
  land "${ms[@]:$half}"
}

# One landing per host at a time, whichever repository it is for: the lock land-git.sh takes.
LOCK=${LAND_LOCK:-/tmp/land-git.lock}
until mkdir "$LOCK" 2>/dev/null; do
  holder=$(cat "$LOCK/pid" 2>/dev/null)
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then rm -rf "$LOCK"; continue; fi
  sleep 15
done
echo $$ >"$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT
trap 'exit 143' TERM
mkdir -p "$G" "$LANDER_GATE_LOGS" || { host_failed "cannot create $G or $LANDER_GATE_LOGS" "$@"; exit 0; }
echo "=== $(date '+%F %T') project-batch $*"
land "$@"
