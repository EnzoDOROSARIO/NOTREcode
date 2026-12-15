#!/usr/bin/env bash
# static-steps.sh [--root DIR] --out DIR [--diagnostics FILE]: run the six static gate steps on one tree and write what
# M3's comparison reads.
#
# `land-git.sh` runs typecheck, lint, fmt, regen, map and features inside every gate; this runs the same six commands on
# main after a push, from main-check's worktree (tooling/land-queue/main-check.sh), in parallel and at a lower priority
# than a gate's test steps, so the base of the next gate's comparison exists. Each step's output and exit code land in
# <out>/<step>.log and <out>/<step>.rc; <out>/diagnostics holds the findings as
# `<step>TAB<path>TAB<rule>TAB<message>` (the rows a base-status record stores), read by the same parser the gate's
# decision uses.
#
# A step that fails or dies is its own answer: its log stays (a red step with no parsed finding is `unknown`, never a
# pass) and the other steps still run. Nothing here changes the unit run's exit code.
set -uo pipefail
usage() { sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 64; }
root="" out="" diagnostics=""
while [ $# -gt 0 ]; do
  case $1 in
    --root) root=${2:-}; shift 2 ;;
    --out) out=${2:-}; shift 2 ;;
    --diagnostics) diagnostics=${2:-}; shift 2 ;;
    --help) usage ;;
    *) echo "static-steps: unknown argument $1" >&2; usage ;;
  esac
done
[ -n "$out" ] || usage
root=${root:-$PWD}
[ -d "$root" ] || { echo "static-steps: $root is not a directory" >&2; exit 66; }
mkdir -p "$out" || exit 66
cd "$root" || exit 66
nice=${LAND_STATIC_NICE:-10}
HAVE_TIMEOUT=0
command -v timeout >/dev/null 2>&1 && HAVE_TIMEOUT=1  # macOS hosts ship no coreutils timeout, and `nice` cannot run a function

# One step, its own log, rc and seconds. Its command is the gate's own (land-git.sh, step_command).
run() { # run <step> <cmd...>
  local step=$1 t
  shift
  t=$(date +%s)
  if [ "$HAVE_TIMEOUT" = 1 ]; then
    ( timeout 900 nice -n "$nice" "$@" ) >"$out/$step.log" 2>&1
  else
    ( nice -n "$nice" "$@" ) >"$out/$step.log" 2>&1
  fi
  echo $? >"$out/$step.rc"
  echo "$step $(cat "$out/$step.rc") $(($(date +%s) - t))s" >>"$out/steps.note"
}
: >"$out/steps.note"
run typecheck node --run typecheck &
run lint node --run lint &
run fmt node --run fmt:check &
run regen node --run regen -- --check &
run map node verification/src/scratch/main.ts map --check &
run features node --run features:check &
wait

# The writer's side of M3: the same scan the gate decides with, listed as the rows a base-status record stores. An
# unreadable step says so on stderr and stores nothing, so the next gate answers `unknown` for it instead of green.
: >"$out/diagnostics"
for step in typecheck lint fmt regen map features; do
  node tooling/land-queue/static-diff-main.ts --step "$step" --output "$out/$step.log" --root "$root" --findings \
    >>"$out/diagnostics" 2>>"$out/findings.err" || echo "static-steps: $step findings are unknown: $(tail -1 "$out/findings.err" 2>/dev/null)" >&2
done
if [ -n "$diagnostics" ]; then
  cp "$out/diagnostics" "$diagnostics" || exit 66
fi
echo "static: $(tr '\n' ' ' <"$out/steps.note")$(wc -l <"$out/diagnostics" | tr -d ' ') finding(s)"
