#!/usr/bin/env bash
# landq.sh — the fleet's landing queue: one consumer, an owned lock, one state per entry, nobody waits to enqueue.
#
#   landq.sh enqueue <branch>... [--by <who>]   queue lines (pushed fleet branches); prints `QUEUED <seq> <branch>`
#   landq.sh status [--json] [--all]            queued and running entries, the last finished ones, the consumer
#   landq.sh cancel <seq|branch>                cancel a queued entry (a running one finishes its gate)
#   landq.sh wait <seq> [--timeout <s>]         block until the entry is pushed, refused, cancelled or failed
#   landq.sh run                                the consumer: drain the queue through land-git.sh on the lander
#   landq.sh unlock                             remove a consumer lock whose owner is gone, unreachable or silent
#   landq.sh stats [--days N] [--json]          gate times: p50/p90 per task, full-run rate and reasons, slow gates
#
# State lives in $LANDQ_DIR (default $MAOCODE_FLEET_DIR/landq): `ledger.tsv` is append-only, one event per line
# (`<seq>\t<time>\t<branch>\t<state>\t<detail>`), and an entry's state is its last event. States: queued, running,
# pushed, refused, host-failed (requeued at most twice), cancelled. `consumer.lock/owner` names the consumer (pid,
# host, start, command) and `consumer.lock/heartbeat` is rewritten every LANDQ_HEARTBEAT seconds (60). The lock is taken
# over at once when its pid is gone or its host does not answer, and after LANDQ_HEARTBEAT_STALE seconds (300) without
# a heartbeat; every entry it left running goes back to the queue, written down. A running batch has its own budget:
# LANDQ_MAX_SELECTED (600 s) while the lander runs a test selection, LANDQ_MAX_FULL (1500 s) when it runs the whole
# unit project (a full-lane line, or the lander's select.note says FULL); past it the consumer ends its own land-git
# process group and the batch is host-failed, requeued. Why: on 2026-12-06 two shell loops each waited on the other's
# lock for two hours (land-line ran land-remote.sh, which exited at once because another drainer held its lock).
set -uo pipefail
FLEET=${MAOCODE_FLEET_DIR:-/Users/astahmer/dev/maocode-threads}
Q=${LANDQ_DIR:-$FLEET/landq}
L=$Q/ledger.tsv
LOCK=$Q/consumer.lock
HB_EVERY=${LANDQ_HEARTBEAT:-60}
HB_STALE=${LANDQ_HEARTBEAT_STALE:-300}
MAX_SELECTED=${LANDQ_MAX_SELECTED:-600}
MAX_FULL=${LANDQ_MAX_FULL:-1500}
POLL=${LANDQ_POLL:-30}
# The lander's gate folder, expanded on the lander (land-git.sh's G; 2026-12-07: was /tmp, which a reboot wipes).
LANDER_GATES=${LANDQ_LANDER_GATES:-'~/fleet/land-git-gates'}
BATCH=${LANDQ_BATCH:-4}
# A line whose own change trips the selector's toolchain rule runs the whole unit project: it is gated alone, so the
# lines around it keep their selection and no batch pays its full run (council 2026-12-07, Sol and DeepSeek Flash).
FULL_RE='^(pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest\.config\.ts|\.node-version|tooling/vitest/)|(^|/)tsconfig[^/]*\.json$'
LANDER=${LANDQ_LANDER:-m1-perso}
LAND_CMD=${LANDQ_LAND_CMD:-bash ~/fleet/bin/land-git.sh}
mkdir -p "$Q"; touch "$L"

now() { date '+%F %T'; }
event() { printf '%s\t%s\t%s\t%s\t%s\n' "$1" "$(now)" "$2" "$3" "${4:-}" >>"$L"; }
# The last event of every entry, in seq order: `<seq>\t<time>\t<branch>\t<state>\t<detail>`.
latest() { awk -F'\t' '{last[$1]=$0} END{for (s in last) print last[s]}' "$L" | sort -n; }
state_of() { latest | awk -F'\t' -v s="$1" '$1==s{print $4}'; }

# A short lock for writers of seq numbers (enqueue runs from many shells at once); never held across a landing.
with_seq_lock() {
  local tries=0
  until mkdir "$Q/.seq.lock" 2>/dev/null; do
    tries=$((tries + 1))
    # A writer that died inside the critical section: its lock is older than any enqueue takes.
    [ $tries -gt 50 ] && [ -n "$(find "$Q/.seq.lock" -maxdepth 0 -mmin +1 2>/dev/null)" ] && rm -rf "$Q/.seq.lock"
    sleep 0.1
  done
  "$@"; local rc=$?
  rmdir "$Q/.seq.lock"
  return $rc
}

enqueue_one() { # enqueue_one <branch> <by>
  local b=$1 by=$2 open seq
  open=$(latest | awk -F'\t' -v b="$b" '$3==b && ($4=="queued" || $4=="running"){print $1; exit}')
  if [ -n "$open" ]; then echo "QUEUED $open $b (already $(state_of "$open"))"; return 0; fi
  seq=$(($(cut -f1 "$L" | sort -n | tail -1 | grep -E '^[0-9]+$' || echo 0) + 1))
  event "$seq" "$b" queued "by=$by"
  echo "QUEUED $seq $b"
}

budget_of() { case $1 in *mode=full*) echo "$MAX_FULL" ;; *) echo "$MAX_SELECTED" ;; esac; }

owner_alive() { # 0 when the lock's owner runs, answers, beats and has no batch far past its budget
  [ -f "$LOCK/owner" ] || return 1
  local pid host started beat t
  read -r pid host started _ <"$LOCK/owner"
  if [ "$host" = "$(hostname -s)" ]; then kill -0 "$pid" 2>/dev/null || return 1
  else ssh -n -o ConnectTimeout=5 -o BatchMode=yes "$host" "kill -0 $pid" >/dev/null 2>&1 || return 1; fi
  beat=$(cat "$LOCK/heartbeat" 2>/dev/null || echo "$started"); t=$(date +%s)
  [ $((t - beat)) -gt "$HB_STALE" ] && return 1
  # A consumer whose own watchdog did not end a batch: that batch is past its budget by more than a heartbeat timeout.
  latest | awk -F'\t' '$4=="running"{print $2"\t"$5}' | while IFS=$'\t' read -r at detail; do
    [ $((t - $(date -j -f '%F %T' "$at" +%s 2>/dev/null || date -d "$at" +%s))) -gt $(($(budget_of "$detail") + HB_STALE)) ] && echo overdue
  done | grep -q overdue && return 1
  return 0
}

take_lock() {
  if mkdir "$LOCK" 2>/dev/null; then :; elif owner_alive; then return 1; else
    # Taken over: whatever the dead owner left running did not finish, so it goes back to the queue.
    latest | awk -F'\t' '$4=="running"{print $1"\t"$3}' | while IFS=$'\t' read -r s b; do event "$s" "$b" queued "requeued: consumer $(cut -d' ' -f1,2 "$LOCK/owner" 2>/dev/null) gone"; done
    rm -rf "$LOCK" && mkdir "$LOCK" || return 1
  fi
  echo "$$ $(hostname -s) $(date +%s) landq run" >"$LOCK/owner"
  date +%s >"$LOCK/heartbeat"
  # The heartbeat runs beside the landing, so a long gate never looks like a dead consumer; it stops with the lock.
  (while sleep "$HB_EVERY"; do [ -d "$LOCK" ] && [ "$(cut -d' ' -f1 "$LOCK/owner" 2>/dev/null)" = "$$" ] || exit 0; date +%s >"$LOCK/heartbeat"; done) &
  HB=$!
  trap 'kill $HB 2>/dev/null; rm -rf "$LOCK"' EXIT
}

# Fleet scripts and people still append to land-remote.txt: each line there is an enqueue.
import_legacy() {
  [ -s "$FLEET/land-remote.txt" ] || return 0
  mv "$FLEET/land-remote.txt" "$Q/.import.$$"
  while read -r b; do [ -n "$b" ] && with_seq_lock enqueue_one "$b" land-remote.txt >/dev/null; done <"$Q/.import.$$"
  rm -f "$Q/.import.$$"
}

host_failed() { # host_failed <seq> <branch> <why>: requeued twice, then refused
  if [ "$(awk -F'\t' -v s="$1" '$1==s && $4=="host-failed"' "$L" | wc -l)" -lt 2 ]; then event "$1" "$2" host-failed "$3"; event "$1" "$2" queued "requeued after a host failure"
  else event "$1" "$2" refused "host failed three times: $3"; fi
}

record_verdicts() { # record_verdicts <seq:branch>... < lander output
  local out; out=$(cat)
  printf '%s\n' "$out" >>"$FLEET/land-queue.log"
  for sb in "$@"; do
    local s=${sb%%:*} b=${sb#*:} v kind detail
    v=$(printf '%s\n' "$out" | grep -E "^VERDICT agent-imp-$b " | tail -1)
    kind=$(echo "$v" | awk '{print $3}'); detail=$(echo "$v" | cut -d' ' -f4- | cut -c1-300)
    case $kind in
      PUSHED) event "$s" "$b" pushed "$detail" ;;
      HOST_FAILED) host_failed "$s" "$b" "$detail" ;;
      NO_TIP) event "$s" "$b" pushed "already on main" ;;
      "") if [ -n "${OVER:-}" ]; then host_failed "$s" "$b" "$OVER"; else event "$s" "$b" refused "no verdict from the lander"; fi ;;
      *) event "$s" "$b" refused "$kind $detail" ;;
    esac
  done
  if printf '%s\n' "$out" | grep -q ' PUSHED '; then (cd "$FLEET" && nohup bash main-check.sh >>main-check.log 2>&1 &); fi
  scp -q -o ConnectTimeout=8 "$LANDER:fleet/known-reds.txt" "$LANDER:fleet/flakes.txt" "$FLEET/" 2>/dev/null || true
  # The lander's gate records (one JSON line per gate, tooling/land-queue/gates.ts), mirrored beside the ledger.
  scp -q -o ConnectTimeout=8 "$LANDER:fleet/gates.jsonl" "$Q/gates.jsonl" 2>/dev/null || true
}

full_lane() { # full_lane <branch>...: the ones whose own diff against main trips FULL_RE, asked of the lander's clone
  ssh -n -o ConnectTimeout=8 "$LANDER" "cd ~/dev/maocode && git fetch -q origin && for b in $*; do git diff --name-only origin/main...origin/\$b 2>/dev/null | grep -qE '$FULL_RE' && echo \$b; done" 2>/dev/null
}

# The next batch: the queue's FIFO prefix, up to BATCH lines, never waiting to fill it. A full-lane line ends the
# prefix before it, and is a batch of one when it heads the queue.
# Prints `full` or `selected` first, then the batch's `<seq>:<branch>` lines.
next_batch() {
  local cands=() full sb
  while IFS=$'\t' read -r s _ b _ _; do cands+=("$s:$b"); [ ${#cands[@]} -ge "$BATCH" ] && break; done < <(latest | awk -F'\t' '$4=="queued"')
  [ ${#cands[@]} = 0 ] && return 0
  full=" $(full_lane $(for sb in "${cands[@]}"; do printf '%s ' "${sb#*:}"; done) | tr '\n' ' ') "
  case $full in *" ${cands[0]#*:} "*) printf 'full\n%s\n' "${cands[0]}"; return 0 ;; esac
  echo selected
  for sb in "${cands[@]}"; do case $full in *" ${sb#*:} "*) break ;; esac; echo "$sb"; done
}

# land <mode> <seq:branch>...: one batch on the lander, under its budget. The budget grows from the selected one to the
# full one when the lander says it runs the whole unit project; past it, the consumer ends the land-git process group it
# started (by the pid the lander's lock names, never by a pattern) and the batch is host-failed.
land_batch() {
  local mode=$1; shift
  local out=$Q/.out.$$ start budget sp
  start=$(date +%s); budget=$(budget_of "mode=$mode"); OVER=""
  ssh -o ServerAliveInterval=30 "$LANDER" "$LAND_CMD $(for sb in "$@"; do printf '%s ' "${sb#*:}"; done)" >"$out" 2>&1 &
  sp=$!
  while kill -0 "$sp" 2>/dev/null; do
    sleep "$POLL"
    if [ "$mode" = selected ] && ssh -n -o ConnectTimeout=8 "$LANDER" "grep -q FULL $LANDER_GATES/select.note" >/dev/null 2>&1; then mode=full; budget=$MAX_FULL; fi
    if [ $(($(date +%s) - start)) -gt "$budget" ] && kill -0 "$sp" 2>/dev/null; then
      OVER="gate over its ${budget} s budget ($mode)"
      ssh -n -o ConnectTimeout=8 "$LANDER" 'p=$(cat /tmp/land-git.lock/pid 2>/dev/null) && [ -n "$p" ] && kill -- -$(ps -o pgid= -p "$p" | tr -d " ") 2>/dev/null; true' >/dev/null 2>&1
      kill "$sp" 2>/dev/null
      break
    fi
  done
  wait "$sp" 2>/dev/null
  record_verdicts "$@" <"$out"
  rm -f "$out"; OVER=""
}

run() {
  take_lock || { echo "landq: consumer already running ($(cat "$LOCK/owner" 2>/dev/null))"; return 0; }
  while :; do
    import_legacy
    local picked=() sb mode=""
    while read -r sb; do [ -z "$mode" ] && { mode=$sb; continue; }; [ -n "$sb" ] && picked+=("$sb"); done < <(next_batch)
    [ ${#picked[@]} = 0 ] && break
    for sb in "${picked[@]}"; do event "${sb%%:*}" "${sb#*:}" running "batch of ${#picked[@]} on $LANDER mode=$mode"; done
    if ! ssh -n -o ConnectTimeout=8 -o BatchMode=yes "$LANDER" true >/dev/null 2>&1; then
      for sb in "${picked[@]}"; do event "${sb%%:*}" "${sb#*:}" queued "lander $LANDER unreachable"; done
      break
    fi
    land_batch "$mode" "${picked[@]}"
  done
}

status() {
  local json=0 all=0
  for a in "$@"; do case $a in --json) json=1 ;; --all) all=1 ;; esac; done
  local owner="none"; [ -f "$LOCK/owner" ] && owner=$(cat "$LOCK/owner") && { owner_alive || owner="$owner (stale)"; }
  if [ $json = 1 ]; then
    latest | awk -F'\t' -v owner="$owner" -v all=$all 'BEGIN{printf "{\"consumer\":\"%s\",\"entries\":[", owner; n=0}
      all==1 || $4=="queued" || $4=="running" || NR>0 {gsub(/"/,"\\\"",$5); rows[NR]=sprintf("{\"seq\":%s,\"time\":\"%s\",\"branch\":\"%s\",\"state\":\"%s\",\"detail\":\"%s\"}",$1,$2,$3,$4,$5); st[NR]=$4}
      END{for(i=1;i<=NR;i++) if(all==1 || st[i]=="queued" || st[i]=="running" || i>NR-10){printf "%s%s", (n++?",":""), rows[i]} print "]}"}'
    return
  fi
  echo "consumer: $owner"
  latest | awk -F'\t' -v all=$all '{st[NR]=$4; row[NR]=sprintf("%5s  %-11s %-28s %s  %s",$1,$4,$3,$2,substr($5,1,110))}
    END{for(i=1;i<=NR;i++) if(all==1 || st[i]=="queued" || st[i]=="running" || i>NR-10) print row[i]}'
}

cancel() {
  local key=${1:?seq or branch} s b st
  read -r s b st < <(latest | awk -F'\t' -v k="$key" '($1==k || $3==k) && ($4=="queued" || $4=="running"){print $1, $3, $4; exit}')
  [ -z "${s:-}" ] && { echo "landq: nothing queued for $key"; return 1; }
  [ "$st" = running ] && { echo "landq: $s $b is running its gate; it lands or is refused, then cancel what is left"; return 1; }
  event "$s" "$b" cancelled "by $(whoami)"; echo "CANCELLED $s $b"
}

# stats: what `tooling/land-queue/gates-main.ts stats` makes of the lander's gates.jsonl, run on the lander's main-check
# worktree (main's tip with its dependencies installed), so this queue needs no checkout of its own.
stats() {
  ssh -n -o ConnectTimeout=8 "$LANDER" "cd ~/fleet/wt/_main-check && node tooling/land-queue/gates-main.ts stats --file ~/fleet/gates.jsonl $*"
}

wait_for() {
  local s=${1:?seq} timeout=${3:-14400} start; start=$(date +%s)
  while :; do
    case $(state_of "$s") in pushed | refused | cancelled) latest | awk -F'\t' -v s="$s" '$1==s'; return 0 ;; "") echo "landq: no entry $s"; return 1 ;; esac
    [ $(($(date +%s) - start)) -gt "$timeout" ] && { echo "landq: $s still $(state_of "$s") after ${timeout}s"; return 2; }
    sleep 15
  done
}

cmd=${1:-status}; shift || true
case $cmd in
  enqueue)
    by=$(whoami); bs=()
    while [ $# -gt 0 ]; do case $1 in --by) by=${2:?}; shift 2 ;; *) bs+=("$1"); shift ;; esac; done
    [ ${#bs[@]} = 0 ] && { echo "usage: landq.sh enqueue <branch>... [--by <who>]" >&2; exit 64; }
    for b in "${bs[@]}"; do with_seq_lock enqueue_one "$b" "$by"; done
    # The consumer starts itself; a second start exits at once when one already holds the lock.
    [ "${LANDQ_NO_START:-0}" = 1 ] || (nohup "$0" run >>"$Q/consumer.log" 2>&1 &)
    ;;
  status) status "$@" ;;
  cancel) cancel "$@" ;;
  wait) wait_for "$@" ;;
  stats) stats "$@" ;;
  run) run ;;
  unlock) if owner_alive; then echo "landq: consumer $(cat "$LOCK/owner") is alive"; exit 1; fi; rm -rf "$LOCK"; echo "landq: unlocked" ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 64 ;;
esac
