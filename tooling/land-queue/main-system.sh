#!/usr/bin/env bash
# main-system.sh: the nightly SYSTEM project on main (lead for the owner, 2026-12-13: the onboarding reds sat unseen on
# main for a week, because main-check runs only the unit project and nothing ran the system tests after a push). Once a
# night (cron on the queue host) it checks out main's tip in its own worktree of the queue's bare repo, runs
# `node --run test:remote -- system` there (sharded over the fleet test workers; this host only packs and ships the
# snapshot), and on a complete run:
#   - writes the red test ids to <fleet>/main-system/reds.txt (main-check carries them into every known-reds rebuild),
#   - merges them into every lander's known reds as `red <id>` (plus `checked <file>` when that list is already on this
#     main), so a gate counts them as already-red-on-main instead of new,
#   - logs one summary line to <fleet>/land-queue.log and, on a NEW red, messages main_check_leads and appends to
#     main_check_notify, as main-check does for the unit project.
#
# The baseline is split into many small shards (15 min each, pulled from one queue as worker slots free up) and has no
# outer all-or-nothing timeout: every shard carries its own wall, armed at its started frame, and a shard that fails on
# its wall or its host is retried once on another worker. A run that leaves shards without a summary writes a PARTIAL
# result -- the reds of the finished shards plus the shards not run, in main-system/partial.txt -- and the next tick
# resumes only those shards at the same sha while main has moved at most MAIN_SYSTEM_RESUME_LINES (20) commits past it.
# reds.txt is written only once every shard has a summary. One run at a time; a main already checked is skipped unless
# MAIN_SYSTEM_FORCE=1.
#
# Locations come from landq.conf (LANDQ_CONFIG; tooling/land-queue/setup-lander.ts --queue): fleet, repo, every `host`
# line with a config= (a when=unreachable host is no lander), main_check_leads, main_check_notify, and the optional
# main_system_workers (a test-workers.json for test:remote; else NOTRECODE_TEST_REMOTE_WORKERS from the environment).
set -uo pipefail
CONF=${LANDQ_CONFIG:-}
fail() { echo "main-system: $1; known reds NOT refreshed. $2"; exit 78; }
[ -f "$CONF" ] || fail "no landq.conf (LANDQ_CONFIG='$CONF')" "Write it with node tooling/land-queue/setup-lander.ts --queue."
conf_fleet="" conf_repo="" conf_main_check_leads="" conf_main_check_notify="" conf_main_system_workers=""
while IFS= read -r line || [ -n "$line" ]; do
  case $line in fleet=* | repo=* | main_check_leads=* | main_check_notify=* | main_system_workers=*) eval "conf_$line" ;; esac
done <"$CONF"
FLEET=$conf_fleet R=$conf_repo LEADS=$conf_main_check_leads NOTIFY=$conf_main_check_notify WORKERS=$conf_main_system_workers
SETUP="node tooling/land-queue/setup-lander.ts --queue --config $CONF"
[ -d "$FLEET" ] || fail "no fleet folder ($CONF fleet=)" "Rewrite it: $SETUP --fleet <dir> …"
git --git-dir="$R" rev-parse --git-dir >/dev/null 2>&1 || fail "repo '$R' is not a git dir ($CONF repo=)" "Rewrite it: $SETUP --repo <bare repo>"
[ -z "$WORKERS" ] || [ -f "$WORKERS" ] || fail "main_system_workers '$WORKERS' is not a file" "Point it at a test-workers.json (tooling/test-remote/README.md)."
cd "$FLEET" || exit 1
OUT=main-system; mkdir -p "$OUT"
mkdir "$OUT/.lock" 2>/dev/null || { echo "main-system: a run holds $FLEET/$OUT/.lock; this one stops"; exit 0; }
trap 'rmdir "$OUT/.lock"' EXIT
log() { printf '%s\n' "$1"; printf '%s %s\n' "$(date '+%F %T')" "$1" >>land-queue.log; }

git --git-dir="$R" fetch -q origin main 2>/dev/null || fail "fetch origin main failed in $R" "Check the bare repo's origin remote."
main_sha=$(git --git-dir="$R" rev-parse FETCH_HEAD)
if [ "$(cat "$OUT/last-sha" 2>/dev/null)" = "$main_sha" ] && [ "${MAIN_SYSTEM_FORCE:-0}" != 1 ]; then echo "main-system: main ${main_sha:0:12} already checked"; exit 0; fi
start=$(date +%s); echo "=== $(date '+%F %T') main-system $main_sha"
# Resume the shards a previous tick left without a summary, at the SAME sha, while main has not moved more than N
# commits past it; once main moved further, drop the partial result and start a fresh plan at main's tip.
STATE=$OUT/partial.txt
resume=0 sha=$main_sha partial_sha=""
if [ -s "$OUT/partial-sha" ] && [ -f "$STATE" ]; then
  partial_sha=$(cat "$OUT/partial-sha")
  if [ "$partial_sha" = "$main_sha" ]; then
    resume=1
  else
    moved=$(git --git-dir="$R" rev-list --count "$partial_sha..$main_sha" 2>/dev/null || echo 999999)
    if [ "$moved" -le "${MAIN_SYSTEM_RESUME_LINES:-20}" ] 2>/dev/null; then resume=1; fi
  fi
  if [ "$resume" = 1 ]; then sha=$partial_sha; else rm -f "$STATE" "$OUT/partial-sha"; fi
fi
[ "$resume" = 1 ] || rm -f "$STATE" "$OUT/partial-sha"
W=$PWD/$OUT/wt
[ -d "$W" ] || git --git-dir="$R" worktree add -f -q --detach "$W" "$sha" || fail "worktree $W could not be added" "Remove it (git --git-dir=$R worktree prune) and rerun."
( cd "$W" && git checkout -q -f --detach "$sha" && git clean -fdq -e node_modules -e .notrecode \
  && nice -n 10 pnpm install --frozen-lockfile --prefer-offline >/dev/null 2>&1 ) || { log "main-system ${main_sha:0:12}: INCOMPLETE (checkout or install failed in $W), known reds kept"; exit 1; }
[ -z "$WORKERS" ] || { mkdir -p "$W/.notrecode" && cp "$WORKERS" "$W/.notrecode/test-workers.json"; }
RUN=$OUT/system-$main_sha.log
# No outer all-or-nothing timeout: the old `timeout 7200` killed finished shards' work. Every shard owns its wall from
# its started frame, failed shards are retried once on another worker, and a run that cannot finish every shard writes
# PARTIAL instead of throwing the finished reds away.
DUR=$OUT/durations.tsv
if [ -s "$DUR" ]; then
  (cd "$W" && nice -n 10 node --run test:remote -- system --shards auto --state "$FLEET/$STATE" --durations "$FLEET/$DUR") >"$RUN" 2>&1
else
  (cd "$W" && nice -n 10 node --run test:remote -- system --shards auto --state "$FLEET/$STATE") >"$RUN" 2>&1
fi
rc=$?
# test:remote prefixes each shard's lines with `[<worker>] ` and repeats the tails as `  [stdout] `; one copy is enough.
sed 's/\x1b\[[0-9;]*m//g' "$RUN" >"$OUT/raw.log"
sed 's/^  \[std\(out\|err\)\] //; s/^\[[^]]*\] //' "$OUT/raw.log" >"$OUT/plain.log"
# What each shard actually took: the suite's real size, and the reason a run that never finished was too big for its wall.
shardSeconds=$(sed -nE 's/^\[remote\] shard [0-9]+\/[0-9]+ on ([^:]+): (exit [0-9]+|timed out) in ([0-9.]+)s$/\1 \3s/p' "$OUT/raw.log" | tr '\n' ';' | sed 's/;$//')
# Remember each file's measured duration for the next plan, so `--shards auto` sizes by recorded time when one exists.
if [ -s "$OUT/plain.log" ]; then
  {
    [ -f "$DUR" ] && cat "$DUR"
    sed -nE 's/^ *[✓×❯] +[a-z]+ +([^ ]+\.test\.[cm]?[jt]sx?) .* ([0-9]+)ms$/\1\t\2/p' "$OUT/plain.log"
  } | awk -F '\t' 'NF == 2 && $1 != "" { a[$1] = $2 } END { for (k in a) printf "%s\t%s\n", k, a[k] }' | sort >"$OUT/durations.next" && mv "$OUT/durations.next" "$DUR"
fi
# The run's partial result (written by test-remote at the state path): `total`, `missing` shards and `red` test ids of
# every finished shard, earlier ticks included. reds.txt waits until every shard has a summary.
if [ ! -s "$STATE" ]; then
  log "main-system ${main_sha:0:12}: INCOMPLETE (rc=$rc, no partial result at $FLEET/$RUN), known reds kept"
  exit 1
fi
stateTotal=$(sed -n 's/^total //p' "$STATE" | head -1)
missing=$(sed -n 's/^missing//p' "$STATE" | head -1 | sed 's/^ *//; s/ *$//')
reds=$(sed -n 's/^red //p' "$STATE" | sort -u)
missingCount=$(printf '%s\n' "$missing" | awk '{ print NF }')
if [ "$missingCount" != 0 ]; then
  printf '%s\n' "$sha" >"$OUT/partial-sha"
  log "main-system ${sha:0:12}: PARTIAL (rc=$rc, ${missingCount} of ${stateTotal:-?} shards not run: ${missing}; $(printf '%s\n' "$reds" | grep -c .) red from finished shards; $FLEET/$STATE), known reds kept"
  exit 1
fi
: >"$OUT/reds-$sha.txt"
[ -z "$reds" ] || printf '%s\n' "$reds" >"$OUT/reds-$sha.txt"
if ! [ -s "$OUT/reds-$sha.txt" ] && [ "$rc" != 0 ]; then
  log "main-system ${sha:0:12}: the run failed (rc=$rc) but no test id was read; known reds kept ($FLEET/$RUN)"
  rm -f "$STATE" "$OUT/partial-sha"
  exit 1
fi
prev=$(cat "$OUT/last-sha" 2>/dev/null)
new=$( [ -n "$prev" ] && grep -vxF -f "$OUT/reds-$prev.txt" "$OUT/reds-$sha.txt" 2>/dev/null)
[ -n "$prev" ] || new=$(cat "$OUT/reds-$sha.txt")
cp "$OUT/reds-$sha.txt" "$OUT/reds.txt.new" && mv "$OUT/reds.txt.new" "$OUT/reds.txt"
# Every lander's known reds: appended and deduplicated; `checked <file>` only when that list is on this very main.
sed -n 's/^host //p' "$CONF" | grep -v 'when=unreachable' | while IFS= read -r h; do
  name=${h%%,*}; alias=$(echo "$h" | tr ',' '\n' | sed -n 's/^ssh=//p'); config=$(echo "$h" | tr ',' '\n' | sed -n 's/^config=//p')
  [ -n "$config" ] || continue
  ssh -o ConnectTimeout=10 -o BatchMode=yes "${alias:-$name}" ". $(printf %q "$config") && K=\${LANDER_KNOWN_REDS:-} && [ -n \"\$K\" ] && mkdir -p \"\$(dirname \"\$K\")\" \
    && { cat \"\$K\" 2>/dev/null; while IFS= read -r id; do echo \"red \$id\"; [ \"\$(head -1 \"\$K\" 2>/dev/null | cut -d' ' -f2)\" = $sha ] && echo \"checked \${id%% > *}\"; done; } \
    | awk '!seen[\$0]++' >\"\$K.system\" && mv \"\$K.system\" \"\$K\"" <"$OUT/reds-$sha.txt" \
    || log "main-system ${sha:0:12}: known reds NOT merged on $name (ssh or LANDER_KNOWN_REDS in $config)"
done
if [ -n "$new" ]; then
  msg="main-system: NEW system red on main ${sha:0:12} (system project, fleet: $stateTotal shards):
$(echo "$new" | head -15)
Fix or quarantine today (AGENTS.md toolchain 9). Full log: $FLEET/$RUN"
  for s in $LEADS; do dshx comm send --quiet --principal main-system "$s" "$msg" >/dev/null 2>&1 || echo "LEAD_NOTICE_FAILED $s"; done
  [ -n "$NOTIFY" ] && printf '%s\n' "$new" | sed "s/^/$(date +%H:%M) MAIN-RED (system) /; s/\$/ after ${sha:0:12}/" >>"$NOTIFY"
fi
echo "$sha" >"$OUT/last-sha"
rm -f "$STATE" "$OUT/partial-sha"
log "main-system ${sha:0:12}: $(wc -l <"$OUT/reds-$sha.txt" | tr -d ' ') red, $(printf '%s' "$new" | grep -c .) new, $(( $(date +%s) - start ))s, shards ${shardSeconds:-?}"
ls -t "$OUT"/system-*.log 2>/dev/null | tail -n +8 | while read -r f; do s=${f##*system-}; rm -f "$f" "$OUT/reds-${s%.log}.txt"; done
