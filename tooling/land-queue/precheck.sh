#!/usr/bin/env bash
# precheck.sh <branch>... — gate a line on an idle lander BEFORE it is queued (2026-12-07). It runs the same staging,
# derived preflight, selected checks and tree guards as a landing, on the first lander whose gate lock is free
# (LANDQ_PRECHECK_FIRST, else the conf order, which lists the spare lander first), and never pushes: a lander never pushes main,
# and a precheck prints no `LANDED` line, so the queue has nothing to push.
#
#   precheck.sh l-r85-foo                 # one line, whatever number of commits it carries
#   precheck.sh l-r85-a l-r85-b           # a batch, gated as the queue would gate it
#
# Exit: 0 every line READY, 1 a refusal (the same verdict format a landing prints), 2 no idle lander or no config.
# Rule (briefs/00-rules.md): queue only after a green precheck.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
[ $# -gt 0 ] || { echo "precheck: name the branch to gate (precheck.sh <branch>...)" >&2; exit 2; }
CONF=${LANDQ_CONFIG:-}
if [ -z "$CONF" ]; then
  for c in "$HERE/landq.conf" "$HERE/../landq.conf"; do [ -f "$c" ] && { CONF=$c; break; }; done
fi
[ -n "$CONF" ] && [ -f "$CONF" ] || {
  echo "precheck: no queue config (looked for landq.conf beside $HERE): write it with node tooling/land-queue/setup-lander.ts --queue" >&2
  exit 2
}
# The host lines, in the same shape landq.sh reads: `host <name>[,ssh=<alias>][,config=<lander.conf>][,when=…][,cmd=…]`.
# Parallel arrays, so this script runs on the bash 3.2 a Mac still has.
# The hosts a queue excludes come from its own `never=` line; no host name is baked in here.
NAMES=(); SSH=(); CFG=(); CMD=(); NEVER_SET=""
while IFS= read -r line || [ -n "$line" ]; do
  line=${line%%#*}
  case $line in
    never=*) NEVER_SET=${line#never=} ;;
    host\ *)
      spec=${line#host }; name=${spec%%,*}; rest=${spec#"$name"}; rest=${rest#,}
      cmd=""; sshh=""; cfg=""
      case $rest in *cmd=*) cmd=${rest#*cmd=}; rest=${rest%%cmd=*} ;; esac
      for kv in ${rest//,/ }; do case $kv in ssh=*) sshh=${kv#ssh=} ;; config=*) cfg=${kv#config=} ;; esac; done
      NAMES+=("$name"); SSH+=("${sshh:-$name}"); CFG+=("$cfg"); CMD+=("$cmd") ;;
  esac
done <"$CONF"
[ ${#NAMES[@]} -gt 0 ] || { echo "precheck: $CONF has no host lines: add them with node tooling/land-queue/setup-lander.ts --queue" >&2; exit 2; }
is_local() { [ "$1" = local ] || [ "$1" = "$(hostname -s)" ] || [ "$1" = "$(hostname)" ]; }
rssh() { local h=$1; shift; if is_local "$h"; then bash -c "$*"; else ssh -n -o ConnectTimeout=8 -o BatchMode=yes -o ServerAliveInterval=5 -o ServerAliveCountMax=3 "$h" "$*"; fi; }
for i in "${!NAMES[@]}"; do
  case " $NEVER_SET " in *" ${NAMES[$i]} "*) continue ;; esac
  ORDER+=("$i")
done
# The quiet lander first: LANDQ_PRECHECK_FIRST names it when set, else the conf order (setup writes the spare lander
# ahead of the live one, so no host name is baked in here).
ORDERED=()
if [ -n "${LANDQ_PRECHECK_HOST:-}" ]; then
  for i in "${ORDER[@]}"; do [ "${NAMES[$i]}" = "$LANDQ_PRECHECK_HOST" ] && ORDERED+=("$i"); done
  [ ${#ORDERED[@]} -gt 0 ] || { echo "precheck: LANDQ_PRECHECK_HOST=$LANDQ_PRECHECK_HOST is not a lander in $CONF" >&2; exit 2; }
elif [ -n "${LANDQ_PRECHECK_FIRST:-}" ]; then
  for i in "${ORDER[@]}"; do [ "${NAMES[$i]}" = "$LANDQ_PRECHECK_FIRST" ] && ORDERED+=("$i"); done
  [ ${#ORDERED[@]} -gt 0 ] || { echo "precheck: LANDQ_PRECHECK_FIRST=$LANDQ_PRECHECK_FIRST is not a lander in $CONF" >&2; exit 2; }
  for i in "${ORDER[@]}"; do [ "${NAMES[$i]}" = "$LANDQ_PRECHECK_FIRST" ] || ORDERED+=("$i"); done
else
  ORDERED=("${ORDER[@]}")
fi
branches="$*"
tried=""
for i in "${ORDERED[@]}"; do
  h=${NAMES[$i]}
  [ -n "${CMD[$i]:-}" ] || { tried="$tried $h(no-cmd)"; continue; }
  [ -n "${CFG[$i]:-}" ] || { tried="$tried $h(no-config)"; continue; }
  lock=$(rssh "$h" 'if [ -d /tmp/land-git.lock ]; then echo busy; else echo idle; fi' 2>/dev/null) || { tried="$tried $h(unreachable)"; continue; }
  [ "$lock" = idle ] || { tried="$tried $h(busy)"; continue; }
  echo "precheck: gating $branches on $h" >&2
  out=$(rssh "$h" "LAND_PRECHECK=1 LANDER_CONFIG=${CFG[$i]} ${CMD[$i]} $branches" 2>&1)
  rc=$?
  printf '%s\n' "$out"
  if printf '%s\n' "$out" | grep -q '^PRECHECK OK '; then exit 0; fi
  [ "$rc" = 0 ] && exit 1
  exit 1
done
echo "precheck: no idle lander to gate $branches ($tried): every gate lock is taken, unreachable or unconfigured. See landq.sh status, or queue anyway knowing the gate may refuse." >&2
exit 2
