#!/usr/bin/env bash
# deferred-system.sh --out <dir> --owner <pid> [--lock <dir>] [--seconds <n>] [--file-seconds <n>] <system test file>...
# The system files landing gates left out, one at a time, in the checkout this runs from (main-check.ts
# --deferred-system starts it on a lander with LANDER_CONFIG set). A landing always goes first: a gate that takes the lock
# ends the running file within seconds, and so does the end of <owner> (the ssh session). A red file runs once more
# before it counts. Prints, tab-separated after DEFERRED:
#   done <file> <seconds>        it ran to its end, red or green
#   red <file> <test id>         failed twice (or ran past --file-seconds, once)
#   flaky <file>                 failed, then passed
#   stopped gate|time|owner [<file it interrupted>]
#   end                          always last; without it the host or the connection failed
set -u
out="" owner="" lock=/tmp/land-git.lock seconds=600 cap=1200
while [ $# -gt 0 ]; do
  case $1 in
    --out) out=$2; shift 2 ;;
    --owner) owner=$2; shift 2 ;;
    --lock) lock=$2; shift 2 ;;
    --seconds) seconds=$2; shift 2 ;;
    --file-seconds) cap=$2; shift 2 ;;
    *) break ;;
  esac
done
[ -n "$out" ] && [ -n "$owner" ] && [ $# -gt 0 ] || { echo "usage: deferred-system.sh --out <dir> --owner <pid> <system test file>..." >&2; exit 2; }
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
rm -rf "$out/run"; mkdir -p "$out/run" "$out/logs" || exit 1
find "$out/logs" -type f -mtime +7 -exec rm -f {} + 2>/dev/null
# The gate's own process functions and host settings (stop_steps, proc_start, lander, TMPDIR), on this run's folders.
export LAND_SOURCE_ONLY=1 LAND_W=$PWD LAND_G=$out/run LAND_STOP_GRACE=${LAND_STOP_GRACE:-5}
. "$here/land-git.sh"
say() { local IFS=$'\t'; echo "DEFERRED	$*"; }
halt() { # halt → why this run must stop now, or nothing
  if kill -0 "$(cat "$lock/pid" 2>/dev/null)" 2>/dev/null; then echo gate; elif ! kill -0 "$owner" 2>/dev/null; then echo owner; fi
}
sweep() { # a server whose test died is reparented and stays: ended here, by the gates' own rule
  local p; for p in $(node "$here/orphan-sweep.ts" --root "$PWD" --budget-seconds 0 --pids 2>/dev/null); do
    kill -TERM -- "-$p" 2>/dev/null || kill -TERM -- "$p" 2>/dev/null
  done
}
run_file() { # run_file <file> <log> → RC: vitest's, 124 past the cap; WHY when interrupted
  local t0=$SECONDS pid
  WHY="" RC=0
  set -m
  pnpm exec vitest run --project system --maxWorkers=1 "$1" >"$2" 2>&1 </dev/null &
  pid=$!
  set +m
  printf '%s\n%s\n' "$pid" "$(proc_start "$pid")" >"$LAND_G/file.pid"
  while kill -0 "$pid" 2>/dev/null; do
    WHY=$(halt)
    [ -z "$WHY" ] && [ $((SECONDS - t0)) -ge "$cap" ] && RC=124
    [ -n "$WHY$([ "$RC" = 0 ] || echo cap)" ] && { stop_steps; break; }
    sleep 1
  done
  wait "$pid" 2>/dev/null; local ended=$?
  [ "$RC" = 124 ] || RC=$ended
  rm -f "$LAND_G/file.pid"; sweep
}
started=$SECONDS
for file in "$@"; do
  why=$(halt)
  [ -z "$why" ] && [ $((SECONDS - started)) -ge "$seconds" ] && why=time
  [ -n "$why" ] && { say stopped "$why"; break; }
  log=$out/logs/$(git rev-parse --short=12 HEAD)-${file//\//-}.log t=$SECONDS
  run_file "$file" "$log"
  if [ -z "$WHY" ] && [ "$RC" != 0 ] && [ "$RC" != 124 ]; then
    mv "$log" "$log.first"; run_file "$file" "$log"
    [ -z "$WHY" ] && [ "$RC" = 0 ] && say flaky "$file"
  fi
  [ -n "$WHY" ] && { say stopped "$WHY" "$file"; break; }
  if [ "$RC" = 124 ]; then say red "$file" "$file (stopped after ${cap}s)"
  elif [ "$RC" != 0 ]; then
    ids=$(lander failing-ids "$log" 2>/dev/null)
    while IFS= read -r id; do say red "$file" "$id"; done <<<"${ids:-$file}"
  fi
  say done "$file" $((SECONDS - t))
done
say end
