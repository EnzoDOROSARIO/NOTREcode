# landq-guard.sh — guarded requeue for landq.sh (sourced, never run). land-10x R2, council 2026-12-13.
#
# 28 of 81 refusals on 2026-12-13 were not the line's fault, and each one cost its owner a refusal→requeue gap of
# 16.7 min (p50) plus a fresh staging: 13 infra (a batch killed mid-gate left "no verdict from the lander", a re-gate left
# "READY from the lander with no push"; every one of those lines landed unchanged on its next try) and 12 static/test
# refusals whose first red line had already refused another branch's batch (main red after a direct push). The queue now
# requeues those itself, under the council's guards:
#   - infra: requeued at most LANDQ_INFRA_RETRIES times (2) per entry, then refused as before; the host that left the
#     partial answer is a canary: its next batch waits for a forced fresh probe (ssh, clone, fetch) before it is trusted.
#   - main red: excused only on an exact fingerprint match (gate + first red line, timings and cache keys stripped) with a
#     refusal of ANOTHER branch in ANOTHER batch within LANDQ_EXCUSE_TTL seconds (7200), never when the line itself changes
#     the file the fingerprint names (or when its files cannot be read), at most LANDQ_EXCUSE_MAX times (2) per entry.
#     An excused entry is held until main@origin moves off the base it was refused on, then gates again; one held past
#     LANDQ_EXCUSE_TTL is refused with the fingerprint, so a main that stays red reaches a human.
#   - idempotency: every requeue carries `key=<branch>@<main sha>`; the same key never requeues an entry twice, and a
#     retroactive excuse never revives an entry whose branch has a newer entry (the owner already requeued it).
# Conflicts are never excused. LANDQ_GUARD=0 turns every guard off (the refusal is recorded exactly as before).
#
# Needs from landq.sh: event, latest, $L, $Q, $REPO; optional line_files/probe_ok/$LANDERS (guard_line_files) and
# probe_lander (guard_canary_ok). The stub test (tooling/land-queue/test/landq-guard-stub.sh) overrides those.

GUARD_ON=${LANDQ_GUARD:-1}
GUARD_INFRA_MAX=${LANDQ_INFRA_RETRIES:-2}
GUARD_EXCUSE_MAX=${LANDQ_EXCUSE_MAX:-2}
GUARD_EXCUSE_TTL=${LANDQ_EXCUSE_TTL:-7200}
GUARD_MAIN_EVERY=${LANDQ_MAIN_FETCH_EVERY:-60}

guard_epoch() { date -j -f '%F %T' "$1" +%s 2>/dev/null || date -d "$1" +%s 2>/dev/null || echo 0; }

# guard_main_sha: main@origin (12 hex), asked of the origin of this queue host's bare repo with ls-remote at most every
# LANDQ_MAIN_FETCH_EVERY seconds (60). ls-remote writes no ref, so it never races a lane's fetch-and-push in the same
# repo. Empty when it cannot be read: every held entry then stays held until its expiry.
guard_main_sha() {
  local f=$Q/.guard-main stamp=0 sha=""
  [ -f "$f" ] && read -r stamp sha <"$f"
  if [ $(( $(date +%s) - ${stamp:-0} )) -ge "$GUARD_MAIN_EVERY" ]; then
    sha=$(git --git-dir="$REPO" ls-remote origin refs/heads/main 2>/dev/null | awk '{print substr($1, 1, 12); exit}')
    printf '%s %s\n' "$(date +%s)" "$sha" >"$f.tmp" 2>/dev/null && mv "$f.tmp" "$f"
  fi
  printf '%s\n' "$sha"
}

# guard_count <seq> <detail-prefix>: how many of this entry's events begin with that detail.
guard_count() { awk -F'\t' -v s="$1" -v p="$2" '$1==s && index($5, p)==1' "$L" | wc -l | tr -d ' '; }
# guard_key_used <seq> <key>: 0 when one of this entry's requeues already carried that key.
guard_key_used() { awk -F'\t' -v s="$1" -v k="key=$2" '$1==s && $4=="queued" && index($5, k) {f=1} END{exit !f}' "$L"; }

# guard_infra <seq> <branch> <why> [host]: a refusal the lander did not decide (no verdict, READY never pushed).
guard_infra() {
  local s=$1 b=$2 why=$3 h=${4:-} n key
  if [ "$GUARD_ON" != 1 ]; then event "$s" "$b" refused "$why"; return; fi
  n=$(guard_count "$s" "infra-requeue")
  key="$b@$(guard_main_sha)"
  if [ "$n" -ge "$GUARD_INFRA_MAX" ]; then event "$s" "$b" refused "$why (infra; requeued $n times already)"; return; fi
  [ -n "$h" ] && guard_canary_set "$h" "$why"
  event "$s" "$b" queued "infra-requeue $((n + 1))/$GUARD_INFRA_MAX: $why${h:+ on $h} key=$key"
}

# The canary: a host that left a partial answer gets no batch until a forced probe passes.
guard_canary_set() { mkdir -p "$Q/canary" && printf '%s %s\n' "$(date +%s)" "$2" >"$Q/canary/$1"; }
# guard_canary_ok <host>: 0 when the host has no canary, or its forced probe passed now (the canary is cleared).
guard_canary_ok() {
  [ -f "$Q/canary/$1" ] || return 0
  probe_lander "$1" 1 >/dev/null 2>&1 || return 1
  rm -f "$Q/canary/$1"
  printf '%s\n' "=== $(date '+%F %T') canary: $1 passed a forced probe after an infra requeue; readmitted" >>"${FLEET:-$Q}/land-queue.log"
  return 0
}

# guard_fingerprint <refusal detail>: `<gate>|<first red line>`, without the run's timings, cache keys, the other red
# steps or the branch name; empty when the detail names no gate (a conflict, a host failure).
guard_fingerprint() {
  local d=$1 gate first
  gate=$(printf '%s\n' "$d" | sed -n 's/.*gate=\([a-z]*\).*/\1/p' | head -1)
  [ -n "$gate" ] || return 0
  first=$(printf '%s\n' "$d" | sed -n 's/.* first=//p' | head -1)
  first=$(printf '%s\n' "$first" | sed -E 's/"key":"[0-9a-f]*",?//g; s/"millis":[0-9]+,?//g; s/ \| also red .*//; s/ gate [0-9]+m[0-9]+s.*//; s/[[:space:]]+$//' | cut -c1-160)
  [ -n "$first" ] || return 0
  printf '%s|%s\n' "$gate" "$first"
}

# guard_fp_path <fingerprint>: the repo path a red line names (`plugins/x/src/y.ts:12`), when it names one.
guard_fp_path() { printf '%s\n' "$1" | grep -oE '[A-Za-z0-9_.@-]+(/[A-Za-z0-9_.@-]+)+\.[a-z]{1,5}' | head -1; }

# guard_line_files <branch>: the files the line changes against main (landq.sh line_files, on the first lander whose
# last probe passed). 1 when nothing can answer: the excuse then fails closed.
guard_line_files() {
  local h
  for h in ${LANDERS:-}; do
    probe_ok "$h" 2>/dev/null || continue
    line_files "$h" "$1" 2>/dev/null && return 0
  done
  return 1
}

# guard_batch_of <seq> <before-time>: the time of this entry's last `running` event before a moment (its batch's start).
guard_batch_of() { awk -F'\t' -v s="$1" -v t="$2" '$1==s && $4=="running" && $2<=t {r=$2} END{print r}' "$L"; }

# guard_excuse <seq> <branch> <refusal detail>: 0 when the refusal is excused (the entry is requeued and held); 1 when
# it stands (the caller records it as a refusal).
guard_excuse() {
  local s=$1 b=$2 d=$3 fp path files base t0 match os ob ot ofp batch obatch gap
  [ "$GUARD_ON" = 1 ] || return 1
  case $d in CONFLICTS* | HOST_FAILED* | "") return 1 ;; esac
  fp=$(guard_fingerprint "$d"); [ -n "$fp" ] || return 1
  path=$(guard_fp_path "$fp")
  if [ -n "$path" ]; then
    files=$(guard_line_files "$b") || return 1
    printf '%s\n' "$files" | grep -qxF "$path" && return 1
  fi
  [ "$(guard_count "$s" "excused:")" -lt "$GUARD_EXCUSE_MAX" ] || return 1
  base=$(guard_main_sha); [ -n "$base" ] || return 1
  guard_key_used "$s" "$b@$base" && return 1
  t0=$(date '+%F %T'); batch=$(guard_batch_of "$s" "$t0")
  # The evidence: the newest refusal of another branch, in another batch, inside the TTL, with the same fingerprint.
  match=""
  while IFS=$'\t' read -r os ot ob ofp; do
    [ "$ob" = "$b" ] && continue
    [ $(( $(guard_epoch "$t0") - $(guard_epoch "$ot") )) -le "$GUARD_EXCUSE_TTL" ] || continue
    [ "$(guard_fingerprint "$ofp")" = "$fp" ] || continue
    # One batch writes its `running` events in one loop, so a second or two apart at most.
    obatch=$(guard_batch_of "$os" "$ot")
    if [ -n "$batch" ] && [ -n "$obatch" ]; then
      gap=$(( $(guard_epoch "$batch") - $(guard_epoch "$obatch") )); [ "${gap#-}" -le 5 ] && continue
    fi
    match="$os $ob $ot"
  done < <(awk -F'\t' -v s="$s" '$4=="refused" && $1!=s {print $1"\t"$2"\t"$3"\t"$5}' "$L")
  [ -n "$match" ] || return 1
  read -r os ob ot <<<"$match"
  event "$s" "$b" queued "excused: main red? ${fp%%|*} first line also refused $ob ($os, $ot); held until main moves off $base key=$b@$base"
  guard_revive "$os" "$ob" "$fp" "$base" "$b" "$s"
  return 0
}

# guard_revive <seq> <branch> <fingerprint> <base> <by-branch> <by-seq>: the first refusal of the pair is excused too,
# when it is still the branch's last word (refused, no newer entry for that branch), it does not change the named file,
# and its caps and key allow it.
guard_revive() {
  local s=$1 b=$2 fp=$3 base=$4 path files last
  last=$(latest | awk -F'\t' -v b="$b" '$3==b {r=$1"\t"$4} END{print r}')
  [ "$last" = "$s"$'\t'refused ] || return 0
  [ "$(guard_count "$s" "excused:")" -lt "$GUARD_EXCUSE_MAX" ] || return 0
  guard_key_used "$s" "$b@$base" && return 0
  path=$(guard_fp_path "$fp")
  if [ -n "$path" ]; then
    files=$(guard_line_files "$b") || return 0
    printf '%s\n' "$files" | grep -qxF "$path" && return 0
  fi
  event "$s" "$b" queued "excused: main red? ${fp%%|*} first line also refused $5 ($6); held until main moves off $base key=$b@$base"
}

# guard_held_filter <main sha>: reads `latest` rows on stdin and drops every excused entry still on the base it was
# refused on (an unknown main holds them all). Rows pass through unchanged otherwise.
guard_held_filter() {
  awk -F'\t' -v m="$1" '
    $4=="queued" && index($5, "excused:")==1 && match($5, /@[0-9a-f]+$/) {
      base = substr($5, RSTART + 1)
      if (m == "" || base == m) next
    }
    {print}'
}

# guard_expire: an excused entry held past LANDQ_EXCUSE_TTL is refused with its fingerprint (main stayed red).
guard_expire() {
  [ "$GUARD_ON" = 1 ] || return 0
  local m now s t b d
  m=$(guard_main_sha); now=$(date +%s)
  latest | awk -F'\t' '$4=="queued" && index($5, "excused:")==1' | while IFS=$'\t' read -r s t b _ d; do
    case $d in *"@$m") ;; *) [ -n "$m" ] && continue ;; esac
    [ $(( now - $(guard_epoch "$t") )) -gt "$GUARD_EXCUSE_TTL" ] || continue
    event "$s" "$b" refused "held ${GUARD_EXCUSE_TTL}s and main did not move off the red: ${d#excused: }"
  done
}
