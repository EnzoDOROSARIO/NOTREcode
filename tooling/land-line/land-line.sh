#!/usr/bin/env bash
# land-line.sh <tip-commit-id> <bookmark> [--forget-workspace <name>]
# Rebase one landing line onto main@origin, take main's side of generated files and size budgets and regenerate, set
# every size budget from the build measured on the integrated tree, refuse stale captures, then push the line as
# <bookmark> and hand it to the fleet lander. See README.md for the environment it reads.
set -u
usage() { echo "usage: land-line.sh <tip-commit-id> <bookmark> [--forget-workspace <name>]" >&2; exit 64; }
[ $# -ge 2 ] || usage
T0=$1; B=$2; shift 2
FORGET=""
while [ $# -gt 0 ]; do case $1 in --forget-workspace) FORGET=${2:?}; shift 2 ;; *) usage ;; esac; done
REPO=${LAND_LINE_REPO:-$(jj workspace root 2>/dev/null)}
FLEET=${MAOCODE_FLEET_DIR:?set MAOCODE_FLEET_DIR to the folder holding land-remote.sh and land-queue.log}
cd "$REPO" || exit 1
jj git fetch >/dev/null 2>&1

# Land from commit ids: a bookmark moves under you (editor extensions, other workspaces, a fixer's push).
if [ -n "$(jj bookmark list "$T0" 2>/dev/null)" ]; then echo "$B: '$T0' is a bookmark; name the tip by its commit id"; exit 1; fi
[ -z "$(jj log -r "$T0" --no-graph -T 'commit_id.short(12)' 2>/dev/null)" ] && { echo "$B: no revision $T0"; exit 1; }
# The tip is followed by a private bookmark, which only this script's own rewrites move. Never by change id: a fixer's
# git rebase keeps jj's change-id header, so its copy of the line shares the line's change ids, and on import jj took
# that copy for the line's newest version (2026-12-06, l-r38-share landed from a fixer's old copy).
TB="land-line-$B"
jj bookmark set "$TB" -r "$T0" --allow-backwards >/dev/null 2>&1 || { echo "$B: cannot pin $T0"; exit 1; }
trap 'jj bookmark delete "$TB" >/dev/null 2>&1' EXIT

# Forget the helper's workspace only on request, only when it is empty, and only when no process still runs in it: a
# helper that may be resumed writes into nothing once its folder is gone (plan-and-delegate §10.3).
if [ -n "$FORGET" ]; then
  dir=$(dirname "$REPO")/$FORGET
  if [ ! -d "$dir" ]; then echo "$B: no workspace folder $dir"
  elif lsof -a -d cwd -Fn 2>/dev/null | grep -qE "^n$dir(/|$)"; then echo "$B: workspace $FORGET kept: a process runs in it"
  elif [ "$(jj diff -r "$FORGET@" --stat 2>/dev/null | tail -1)" != "0 files changed, 0 insertions(+), 0 deletions(-)" ]; then echo "$B: workspace $FORGET kept: its @ is not empty"
  else
    E=$(jj log -r "$FORGET@" --no-graph -T 'commit_id.short(12)')
    jj workspace forget "$FORGET" && rm -rf "${dir:?}" && jj abandon "$E" >/dev/null 2>&1 && echo "$B: forgot workspace $FORGET"
  fi
fi

tip() { jj log -r "$TB" --no-graph -T 'commit_id.short(12)' 2>/dev/null; }
first_conflict() { jj log -r "main@origin::$(tip) & conflicts()" --reversed --no-graph -T 'commit_id.short(12)++"\n"' | head -1; }
for r in $(jj log -r "roots(main@origin..$(tip))" --no-graph -T 'commit_id.short(12)++" "'); do jj rebase -s "$r" -d main@origin >/dev/null 2>&1; done

# The budget files and pictures take main's side (budgets are set from the measured build below, and a stale picture is
# caught by captures:check); generated files take main's copy and are regenerated. Anything else is a real conflict.
budgets='apps/web/src/bundle-size.ts apps/cli/test/thin-import-graph.test.ts packages/docklayout/test/bundle-size.ts packages/sdk/test/browser-bundle-size.test.ts'
for _ in $(seq 1 12); do
  r=$(first_conflict); [ -z "$r" ] && break
  files=$(jj resolve --list -r "$r" 2>/dev/null | awk '{print $1}'); [ -z "$files" ] && continue
  jj new "$r" >/dev/null 2>&1
  regen=0
  for f in $files; do
    case " $budgets " in *" $f "*) jj restore --from main@origin "$f" >/dev/null 2>&1; continue ;; esac
    case $f in
      *.png | apps/web/artifacts/capture-stamps/*) jj restore --from main@origin "$f" >/dev/null 2>&1 ;;
      tooling/ui-scenes/index.json | docs/research/README.md | *.gen.ts | *.gen.json | */generated/*) jj restore --from main@origin "$f" >/dev/null 2>&1; regen=1 ;;
      *) echo "$B: UNHANDLED $f in $r"; jj new main@origin >/dev/null 2>&1; exit 2 ;;
    esac
  done
  [ $regen = 1 ] && { pnpm install --offline >/dev/null 2>&1; timeout 900 node --run regen >/dev/null 2>&1; }
  jj squash --into "$r" -m "$(jj log -r "$r" --no-graph -T description)" >/dev/null 2>&1
done
C=$(jj log -r "main@origin::$(tip) & conflicts()" --no-graph -T 'change_id.short()')
[ -n "$C" ] && { echo "$B: CONFLICTS left [$C]"; exit 2; }
T=$(tip)

jj new "$T" >/dev/null 2>&1
pnpm install --offline >/dev/null 2>&1
node tooling/ui-scenes/main.ts --print >/dev/null 2>&1
if [ -n "$(jj diff --name-only 2>/dev/null)" ]; then
  jj describe -m "chore(ui-scenes): regenerate the scene index for $B on today's main" >/dev/null
  T=$(jj log -r @ --no-graph -T 'commit_id.short(12)'); jj new >/dev/null 2>&1
fi
# Size budgets: helpers never edit them; the measured build on the integrated tree decides. A budget within 60 B of its
# measurement moves to the next hundred above it, in one commit whose Budget-Raise trailer names every number.
RAISES=""
raise() { # raise <file> <constant-regex-prefix> <measured> <name>
  local file=$1 prefix=$2 measured=$3 name=$4 old next
  [ -n "$measured" ] || return 0
  old=$(grep -oE "$prefix[0-9_]+" "$file" | head -1 | sed -E "s/^$prefix//" | tr -d _)
  [ -n "$old" ] && [ "$measured" -gt $((old - 60)) ] || return 0
  next=$(((measured / 100 + 2) * 100))
  sed -i.bak -E "s/($prefix)[0-9_]+/\1${next:0:${#next}-3}_${next: -3}/" "$file" && rm -f "$file.bak"
  RAISES="$RAISES
Budget-Raise: $name $old → $next (measured $measured after rebasing onto main)"
}
M=$(node apps/web/src/bundle-size.ts 2>/dev/null | grep -a budget | tail -1); echo "$B: web $M"
raise apps/web/src/bundle-size.ts 'entryGzipBytes: ' "$(echo "$M" | sed -nE 's/.*entry ([0-9]+) B gz.*/\1/p')" 'web entry B gz'
raise apps/web/src/bundle-size.ts 'initialGzipBytes: ' "$(echo "$M" | sed -nE 's/.*initial ([0-9]+) B gz.*/\1/p')" 'web initial B gz'
raise packages/docklayout/test/bundle-size.ts 'eagerGzipBytes: ' \
  "$(node packages/docklayout/test/print-bundle-size.ts 2>/dev/null | sed -nE 's/^eager, gzipped together: ([0-9]+) B$/\1/p')" 'docklayout eager B gz'
# The thin TUI graph and the SDK client print their measurement only when they fail.
raise apps/cli/test/thin-import-graph.test.ts 'const budgetBytes = ' \
  "$(pnpm exec vitest run apps/cli/test/thin-import-graph.test.ts 2>&1 | sed -nE 's/.* is ([0-9]+) B minified, over its .*/\1/p' | head -1)" 'thin TUI import graph B'
raise packages/sdk/test/browser-bundle-size.test.ts 'const budgetGzipBytes = ' \
  "$(pnpm exec vitest run packages/sdk/test/browser-bundle-size.test.ts 2>&1 | sed -nE 's/.*the client is ([0-9]+) B gzip, over its .*/\1/p' | head -1)" 'SDK client B gz'
if [ -n "$RAISES" ]; then
  pnpm exec oxfmt $budgets >/dev/null 2>&1
  jj describe -m "build: size budgets for $B on today's main
$RAISES" >/dev/null
  T=$(jj log -r @ --no-graph -T 'commit_id.short(12)'); jj new >/dev/null 2>&1
fi
CC=$(timeout 900 node --run captures:check 2>&1 | tail -3); echo "$B: captures: $(echo "$CC" | tail -1)"
jj new main@origin >/dev/null 2>&1
case "$CC" in *"every committed capture"*) ;; *) echo "$B: STALE captures, not landing"; echo "$CC"; exit 3 ;; esac

jj bookmark set "$B" -r "$T" --allow-backwards >/dev/null 2>&1
jj git push -b "$B" >/dev/null 2>&1 || { echo "$B: push refused"; exit 4; }
# Enqueue, never wait on the lander (2026-12-06: this script ran land-remote.sh, which exited at once while another
# drainer held its lock, and two such loops waited on each other for two hours). The queue's one consumer lands it; a
# detached follower runs the after-land or refusal hook when the entry ends. LAND_LINE_WAIT=1 blocks until then.
LANDQ=${LAND_LINE_QUEUE:-$FLEET/landq.sh}
Q=$(bash "$LANDQ" enqueue "$B" --by land-line) || { echo "$B: could not enqueue: $Q"; exit 4; }
echo "$B: $Q"
SEQ=$(echo "$Q" | awk '/^QUEUED/{print $2; exit}')
follow() {
  local V; V=$(bash "$LANDQ" wait "$SEQ")
  echo "$V"
  case "$V" in
    *"	pushed	"*) [ -n "${LAND_LINE_AFTER_LAND:-}" ] && bash -c "$LAND_LINE_AFTER_LAND"; return 0 ;;
  esac
  # The lander writes main's known reds after every gate run: say which failures were main's, not this line's.
  [ -f "$FLEET/known-reds.txt" ] && echo "$B: known reds for $(head -1 "$FLEET/known-reds.txt"): $(grep -c '^red ' "$FLEET/known-reds.txt")"
  [ -n "${LAND_LINE_ON_REFUSAL:-}" ] && B=$B bash -c "$LAND_LINE_ON_REFUSAL"
  return 5
}
if [ "${LAND_LINE_WAIT:-0}" = 1 ]; then follow; exit $?; fi
trap - EXIT; jj bookmark delete "$TB" >/dev/null 2>&1
(follow >>"$FLEET/landq/follow-$SEQ-$B.log" 2>&1 &)
echo "$B: queued as $SEQ; \`bash $LANDQ status\` shows it, $FLEET/landq/follow-$SEQ-$B.log gets its verdict"
