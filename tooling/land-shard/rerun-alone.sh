#!/usr/bin/env bash
# rerun-alone.sh <tree> <out-log> <file>...
# Reruns the test files a landing gate found newly red, alone (one worker), on the least-loaded fleet host instead of
# the lander that just ran every gate at once: on 2026-12-07 lines bounced on files that pass alone (flows, media,
# file-changed, composer-popover-slot) because the "rerun alone" ran on the loaded lander. Up to $RERUN_TRIES (2)
# completed runs, each on the next least-loaded host; the second runs only what the first left red, so a test is red in
# <out-log> only when it failed on every try. A host that answers without vitest's summary (unreachable, install
# failure, OOM) does not count as a try.
#
# Hosts: $SHARD_HOSTS_FILE (default ~/fleet/shard-hosts.tsv), shard-unit.sh's table:
#   <name> <ssh-target|local> <port> <cores> <max-workers> <speed>
# ranked by load1 / cores, skipping unreachable hosts and those under 2 GB free. Remote hosts get <tree> by rsync
# (no node_modules, .git or build output) into ~/fleet/ci/rerun-alone and install from its lockfile.
#
# Prints one line, `RERAN <host>[,<host>]` (`RERAN none (<why>)` when no host completed a run). Exit 0: every file
# passed on some try; 1: a test failed on every try; 75: no host completed a run (<out-log> then names no test, so the
# caller keeps every failure).
set -uo pipefail
TREE=${1:?usage: rerun-alone.sh <tree> <out-log> <file>...}; OUT=${2:?out-log}; shift 2
[ $# -gt 0 ] || { echo "RERAN none (no file to rerun)"; : >"$OUT"; exit 0; }
HOSTS_FILE=${SHARD_HOSTS_FILE:-$HOME/fleet/shard-hosts.tsv}
TRIES=${RERUN_TRIES:-2}
TIMEOUT=${RERUN_TIMEOUT:-900}
DIR=${RERUN_DIR:-fleet/ci/rerun-alone}
RPATH='export PATH=$HOME/.nix-profile/bin:$HOME/.local/share/pnpm/bin:$HOME/.local/share/fnm/node-versions/v24.11.1/installation/bin:$PATH TMPDIR=$HOME/fleet/tmp-ci; mkdir -p $TMPDIR'
command -v timeout >/dev/null || timeout() { shift; "$@"; }  # macOS hosts ship no coreutils timeout
TREE=$(cd "$TREE" && pwd -P) || exit 64
rssh() { local t=$1 p=$2; shift 2; ssh -n -o ConnectTimeout=6 -o BatchMode=yes -o ServerAliveInterval=30 -p "$p" "$t" "$@"; }
strip() { sed 's/\x1b\[[0-9;]*m//g' "$1"; }
# The run's own summary is its LAST `Test Files` line and counts every file it was given (tests that spawn vitest print
# summaries of their own mid-log).
complete() { local n; n=$(strip "$1" | grep -E '^ +Test Files ' | tail -1 | sed -nE 's/.*\(([0-9]+)\)[[:space:]]*$/\1/p'); [ -n "$n" ] && [ "$n" -ge "$2" ]; }
failing_files() { strip "$1" | grep -E '^ FAIL ' | sed -E 's/^ FAIL +(\|?[a-z]+\|? +)?//; s/ > .*//; s/ +\[ [^]]* \]$//; s/ +[0-9]+ms$//' | grep -E '\.test\.[cm]?[jt]sx?$' | sort -u; }

NOTE=""
ranked() { # → `<score> <name> <target> <port>` lines, least loaded first
  local name target port cores maxw speed load mem
  while read -r name target port cores maxw speed; do
    case $name in '' | \#*) continue ;; esac
    if [ "$target" = local ]; then
      load=${RERUN_LOCAL_LOAD:-$( (sysctl -n vm.loadavg 2>/dev/null | awk '{print $2}') || cut -d' ' -f1 /proc/loadavg)}; mem=999
    else
      load=""; mem=0
      read -r load mem < <(rssh "$target" "$port" 'echo $(cut -d" " -f1 /proc/loadavg) $(awk "/MemAvailable/{print int(\$2/1048576)}" /proc/meminfo)' 2>/dev/null) || true
      [ -z "$load" ] && { echo "skip $name unreachable" >&2; continue; }
    fi
    [ "${mem%%.*}" -lt 2 ] && { echo "skip $name mem-${mem}G" >&2; continue; }
    awk -v l="$load" -v c="$cores" -v n="$name" -v t="$target" -v p="$port" 'BEGIN{printf "%.3f %s %s %s\n", l / (c > 0 ? c : 1), n, t, p}'
  done <"$HOSTS_FILE" | sort -n
}

run_on() { # run_on <target> <port> <log> <file>...
  local target=$1 port=$2 log=$3; shift 3
  if [ "$target" = local ]; then
    (cd "$TREE" && timeout "$TIMEOUT" pnpm exec vitest run --maxWorkers=1 "$@") >"$log" 2>&1
    return
  fi
  local ssh_e="ssh -p $port -o ConnectTimeout=6 -o BatchMode=yes" shipped
  rsync -a --delete -e "$ssh_e" --exclude node_modules --exclude .git --exclude dist --exclude dist.next --exclude dist.prev \
    --exclude .tmp --exclude .runtime --exclude .turbo --exclude .alchemy --exclude '*.tsbuildinfo' "$TREE/" "$target:$DIR/" >"$log" 2>&1
  shipped=$?; [ "$shipped" = 24 ] && shipped=0
  [ "$shipped" = 0 ] || { echo "rerun-alone: shipping the tree failed" >>"$log"; return 75; }
  rssh "$target" "$port" "$RPATH; cd $DIR && git init -q 2>/dev/null; timeout 900 pnpm install --frozen-lockfile --prefer-offline >.rerun-alone.install.log 2>&1" >>"$log" 2>&1 \
    || { echo "rerun-alone: install failed" >>"$log"; return 75; }
  rssh "$target" "$port" "$RPATH; cd $DIR && timeout $TIMEOUT pnpm exec vitest run --maxWorkers=1 $*" >"$log" 2>&1
}

RANK=$(ranked 2>"$OUT.skipped")
NOTE=$(tr '\n' ';' <"$OUT.skipped" | sed 's/;$//'); rm -f "$OUT.skipped"
[ -n "$RANK" ] || { echo "rerun-alone: no host reachable ($NOTE)" >"$OUT"; echo "RERAN none (no host reachable${NOTE:+: $NOTE})"; exit 75; }
# The ranking twice: with one usable host, the second try runs there again.
HOSTS=$(printf '%s\n%s\n' "$RANK" "$RANK")
remaining=("$@"); tries=0; reran=(); last=""; lastrc=75; i=0
while read -r _ name target port; do
  [ "$tries" -ge "$TRIES" ] && break
  i=$((i + 1)); log="$OUT.$i-$name"
  run_on "$target" "$port" "$log" "${remaining[@]}"; rc=$?
  if ! complete "$log" "${#remaining[@]}"; then NOTE="${NOTE:+$NOTE; }$name gave no summary (rc $rc)"; continue; fi
  tries=$((tries + 1)); reran+=("$name"); last=$log; lastrc=$rc
  [ "$rc" = 0 ] && break
  mapfile -t red < <(failing_files "$log" | grep -xF -f <(printf '%s\n' "${remaining[@]}"))
  # Red without a named test (an unhandled error): nothing narrows, and every failure stands.
  [ ${#red[@]} = 0 ] && break
  remaining=("${red[@]}")
done <<<"$HOSTS"
where=$(IFS=,; echo "${reran[*]}")
if [ -z "$last" ]; then
  echo "rerun-alone: no host completed a run (${NOTE})" >"$OUT"
  echo "RERAN none (${NOTE})"; exit 75
fi
cp "$last" "$OUT"
echo "RERAN $where${NOTE:+ ($NOTE)}"
[ "$lastrc" = 0 ] && exit 0
exit 1
