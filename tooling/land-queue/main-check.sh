#!/usr/bin/env bash
# main-check.sh: the full unit project on main, off the landing path (owner, 2026-12-06: a landing's checks take at most
# 3 min). landq.sh starts it in the background after every push. It runs the whole `unit` project on main's tip, sharded
# over the fleet hosts from the lander's own main-check worktree with `shard-unit.sh --record`, installs the result as
# the lander's test map (what checks.select reads: dependencies.json, reads.json, results.json, sha) and main's known
# reds, and on a NEW red messages the leads with the red tests and the landings since the last green run.
# One run at a time; a push while it runs leaves a .pending mark and the loop takes the newest main next.
#
# Every location comes from landq.conf (LANDQ_CONFIG, which landq.sh passes; tooling/land-queue/setup-lander.sh --queue):
#   fleet, repo                the queue host's folder (state goes to <fleet>/main-check) and the bare repo it pushes from
#   the first `host` line      the lander (ssh=<alias> or its name) and its lander.conf (config=)
#   main_check_wt              the lander-side worktree main-check owns (never the lander's _lander or _lander-main)
#   main_check_out             the lander-side folder shard-unit writes the run to
#   main_check_reserve         optional shard-hosts regex used only as a reserve (the lander keeps its cores for landings)
#   main_check_leads           optional DSH sessions told about a new red; main_check_notify: optional log that gets one line per new red
# The lander's clone, test map, known reds and PATH come from its lander.conf.
set -uo pipefail
CONF=${LANDQ_CONFIG:-}
fail() { echo "main-check: $1; test map and known reds NOT refreshed. $2"; exit 78; }
[ -f "$CONF" ] || fail "no landq.conf (LANDQ_CONFIG='$CONF')" "Write it with tooling/land-queue/setup-lander.sh --queue and start main-check through landq.sh."
conf_fleet="" conf_repo="" conf_state="" conf_checkout="" conf_main_check_wt="" conf_main_check_out="" conf_main_check_reserve="" conf_main_check_leads="" conf_main_check_notify=""
# The values are shell-quoted by setup-lander.sh (printf %q), read the way landq.sh reads them.
while IFS= read -r line || [ -n "$line" ]; do
  case $line in fleet=* | repo=* | state=* | checkout=* | main_check_wt=* | main_check_out=* | main_check_reserve=* | main_check_leads=* | main_check_notify=*) eval "conf_$line" ;; esac
done <"$CONF"
FLEET=$conf_fleet; R=$conf_repo; MWT=$conf_main_check_wt; MOUT=$conf_main_check_out
STATE=$conf_state; CHECKOUT=$conf_checkout
RESERVE=$conf_main_check_reserve; LEADS=$conf_main_check_leads; NOTIFY=$conf_main_check_notify
HOST_LINE=$(sed -n 's/^host //p' "$CONF" | head -1)
LANDER=$(echo "$HOST_LINE" | tr ',' '\n' | sed -n 's/^ssh=//p'); [ -n "$LANDER" ] || LANDER=${HOST_LINE%%,*}
LANDER_CONF=$(echo "$HOST_LINE" | tr ',' '\n' | sed -n 's/^config=//p')
SETUP="tooling/land-queue/setup-lander.sh --queue --config $CONF"
[ -d "$FLEET" ] || fail "no fleet folder ($CONF fleet=)" "Rewrite it: $SETUP --fleet <dir> …"
# 2026-12-13: R came from a thread workspace; the thread was archived on Dec 8, every run since exited with nothing but
# git's own error in the log, and the lander's test map froze for five days (221 unit files unrecorded, run by every gate).
git --git-dir="$R" rev-parse --git-dir >/dev/null 2>&1 || fail "repo '$R' is not a git dir ($CONF repo=)" "Rewrite it: $SETUP --repo <bare repo>"
[ -n "$LANDER" ] && [ -n "$LANDER_CONF" ] || fail "no lander with a config= in the first host line of $CONF" "Rewrite it: $SETUP --host <name>,config=<lander.conf> …"
[ -n "$MWT" ] && [ -n "$MOUT" ] || fail "no main_check_wt / main_check_out in $CONF" "Rewrite it: $SETUP --main-check-wt <dir on the lander> --main-check-out <dir on the lander> …"
cd "$FLEET" || exit 1
OUT=main-check; mkdir -p "$OUT"
touch "$OUT/.pending"
mkdir "$OUT/.lock" 2>/dev/null || exit 0
trap 'rmdir "$OUT/.lock"' EXIT
# A baseline nobody wrote: main-system.sh was started by cron only until 2026-12-14, and a queue host without that cron
# left every gate counting main's system reds as new. Loud, once per run, naming the one command that writes it.
if [ ! -f "$FLEET/main-system/reds.txt" ]; then
  echo "WARNING main-check: no main-system/reds.txt: every gate counts main's system reds as new until one system run writes the baseline. Run: bash $(dirname "$0")/landq.sh system-run (and set main_system_workers= in $CONF so the consumer keeps it fresh)"
fi
# on_lander <script>: runs on the lander with its lander.conf sourced and its PATH.
on_lander() { ssh -o ServerAliveInterval=30 "$LANDER" ". $(printf %q "$LANDER_CONF") && export PATH=\$LANDER_PATH:\$PATH && $1"; }
# run_unit <sha>: writes $OUT/remote.rc (`rc=N reason=…`: 0 green, 1 reds, 75 a shard never completed, 128 the run could not
# start). The tree checks itself with its own shard-unit.sh. 2026-12-07: a single host OOM-killed runs twice in a row
# (rc=137), hence the sharding.
# Every step that can end the run names itself in remote.rc: a bare `rc=128` (2026-12-14: shards went RETRY then rc 1 and
# the record said only "INCOMPLETE (rc=128)") leaves the next person guessing whether it was the fetch, the worktree, the
# checkout, the install or the shard script. The file lands in the lander's own run folder and is copied back, because a
# path expanded here names a directory the lander does not have (2026-12-14: every run wrote
# `main-check/remote.rc: No such file or directory`, so the queue host read an old reason, or none).
#
# 2026-12-14: main-check trusted `[ -d "$W" ]` as proof of a worktree. The clone had pruned the registration of a tree
# left in place, so `git checkout` inside it died with `fatal: gitfile does not point to a valid repository`, every run
# after 06:52 that day failed at that step, and the previous shards' tests.log was scp'd back and installed as the new
# tip's record (202 reds on a main with ~24). Hence: a worktree the clone no longer knows is removed and re-added, a
# checkout that is not at the commit main names is a reason of its own, and the shard's old output is deleted before the
# shard runs so no run is ever recorded from another run's log.
run_unit() {
  on_lander "set -u; W=$(printf %q "$MWT"); O=$(printf %q "$MOUT"); F=$(printf %q "$1"); CL=\$LANDER_CLONE
    mkdir -p \"\$O\" 2>/dev/null || { echo \"main-check: cannot create \$O on the lander\" >&2; exit 0; }
    wt_ok() { git -C \"\$W\" rev-parse --is-inside-work-tree >/dev/null 2>&1; }
    git -C \"\$CL\" fetch -q origin || { echo 'rc=128 reason=git fetch failed in the lander clone (origin unreachable)' >\"\$O/remote.rc\"; exit 0; }
    case \"\$W\" in ''|/) echo 'rc=128 reason=main_check_wt is empty or /' >\"\$O/remote.rc\"; exit 0;; esac
    case \"\$W\" in \"\${LANDER_WT:-}\"|\"\${LANDER_MAIN_WT:-}\") echo 'rc=128 reason=main_check_wt names the lander worktree, which main-check never touches' >\"\$O/remote.rc\"; exit 0;; esac
    if [ -d \"\$W\" ] && ! wt_ok; then
      echo \"main-check: \$W is not a usable git checkout (its .git gitfile names a worktree \$CL no longer has): removing it and adding it back\"
      rm -rf -- \"\$W\" || { echo 'rc=128 reason=the main-check worktree is a dangling checkout and could not be removed' >\"\$O/remote.rc\"; exit 0; }
      git -C \"\$CL\" worktree prune
    fi
    [ -d \"\$W\" ] || git -C \"\$CL\" worktree add -f -q --detach \"\$W\" \"\$F\" || { echo 'rc=128 reason=git worktree add failed (does the clone have that commit?)' >\"\$O/remote.rc\"; exit 0; }
    cd \"\$W\" || { echo 'rc=128 reason=the main-check worktree is gone' >\"\$O/remote.rc\"; exit 0; }
    wt_ok || { echo 'rc=128 reason=the main-check worktree is not a usable git checkout' >\"\$O/remote.rc\"; exit 0; }
    git checkout -q -f --detach \"\$F\" || { echo 'rc=128 reason=git checkout failed in the main-check worktree' >\"\$O/remote.rc\"; exit 0; }
    [ \"\$(git rev-parse HEAD)\" = \"\$F\" ] || { echo 'rc=128 reason=the main-check worktree is not at the commit main names' >\"\$O/remote.rc\"; exit 0; }
    git clean -fdq -e node_modules
    mkdir -p \"\$O\"
    rm -f \"\$O/tests.log\" \"\$O/shards.note\" \"\$O/dependencies.json\" \"\$O/results.json\" \"\$O/reads.json\"
    pnpm install --frozen-lockfile --prefer-offline >/dev/null 2>&1 || { echo 'rc=1 reason=pnpm install failed in the main-check worktree' >\"\$O/remote.rc\"; exit 0; }
    LANDER_CONFIG=$(printf %q "$LANDER_CONF") SHARD_RESERVE=$(printf %q "$RESERVE") bash tooling/land-shard/shard-unit.sh \"\$W\" \"\$O\" --tag main-check --record >\"\$O.out\" 2>&1
    urc=\$?
    echo rc=\$urc >\"\$O/remote.rc\"
    # M3 (refusal-drop): the six static steps a gate runs, on this sha, off the landing path. They never change the
    # unit run's rc; a step that could not run stores no diagnostic for itself, so the next gate answers unknown.
    case \$urc in
      0 | 1) rm -rf \"\$O/static\" \"\$O/static-diagnostics\"
        bash tooling/land-queue/static-steps.sh --root \"\$W\" --out \"\$O/static\" --diagnostics \"\$O/static-diagnostics\" >\"\$O/static.log\" 2>&1 ;;
    esac"
}

# why_remote: the reason run_unit wrote beside its exit code, or a hint when the run wrote none.
why_remote() { sed -n 's/.*reason=\(.*\)/\1/p' "$OUT/remote.rc" 2>/dev/null | head -1; }
# collect <sha>: one lander run's output, its shard summaries in $OUT/total. 0 when a summary came back, 1 when the run
# was incomplete (no output, an rc=75 shard, or no vitest summary at all): the caller retries and then says why.
collect() {
  run_unit "$1"
  rm -f "$OUT/remote.rc"
  scp -q "$LANDER:$MOUT/remote.rc" "$OUT/remote.rc" 2>/dev/null || : >"$OUT/remote.rc"
  scp -q "$LANDER:$MOUT/tests.log" "$LANDER:$MOUT/shards.note" "$OUT/" || { : >"$OUT/total"; rm -f "$OUT/shards.note"; return 1; }
  mv "$OUT/tests.log" "$OUT/unit-$1.log"
  # M3's artifacts ride along and are optional: a lander whose tree predates static-steps.sh answers nothing, and the
  # next gate then reads the base as unknown rather than as green.
  scp -q "$LANDER:$MOUT/static.log" "$OUT/static-$1.log" 2>/dev/null || :
  scp -q "$LANDER:$MOUT/static-diagnostics" "$OUT/static-$1.diagnostics" 2>/dev/null || :
  # One summary per shard: every one must be there (shard-unit retries a dead shard once on another host). A run
  # without vitest's summary writes nothing (2026-12-06: two killed runs each wrote `checked *` with 0 reds).
  sed 's/\x1b\[[0-9;]*m//g' "$OUT/unit-$1.log" | grep -E '^ +Tests ' | sed -E 's/^ +Tests +//' | tr '\n' ';' >"$OUT/total"
  [ -s "$OUT/total" ] || return 1
  grep -q 'rc=75' "$OUT/remote.rc" && return 1
  return 0
}
# publish_diagnostics <sha>: the static diagnostics main-check found on that sha, where M3's comparison reads them. The
# queue state's record is what the hold and `base-status-main.ts status` answer on this host; a gate runs on a lander,
# which has no copy of this host's queue state, so every candidate lander also gets the record beside its known reds
# (<folder of LANDER_KNOWN_REDS>/base-status/<sha>.json — the path land-git.sh derives). Never a reason to fail a run:
# a base nobody wrote is `unknown` for the next gate, never green.
publish_diagnostics() { # publish_diagnostics <sha>
  local sha=$1 file=$OUT/static-$1.diagnostics record=$OUT/base-status-$1.json line name alias config dest
  if [ ! -s "$file" ]; then
    echo "main-check ${sha:0:12}: no static diagnostics came back ($file is missing or empty); the next gates read M3's base for it as unknown"
    return 0
  fi
  if [ -n "$STATE" ] && [ -n "$CHECKOUT" ] && [ -f "$CHECKOUT/plugins/integration-queue/src/base-status-main.ts" ]; then
    ( cd "$CHECKOUT" && node plugins/integration-queue/src/base-status-main.ts write --dir "$STATE" --sha "$sha" --source main-check --diagnostics "$file" ) \
      || echo "main-check ${sha:0:12}: WARNING base-status write failed; the hold does not see this sha's static diagnostics"
  else
    echo "main-check ${sha:0:12}: WARNING no checkout= in $CONF names a main checkout with dependencies (write it with $SETUP --checkout <dir>); the hold does not see this sha's static diagnostics"
  fi
  node -e 'const fs = require("fs"); const [sha, file, out] = process.argv.slice(1); const diagnostics = fs.readFileSync(file, "utf8").split("\n").filter(line => line !== ""); fs.writeFileSync(out, JSON.stringify({ sha, diagnostics }) + "\n")' "$sha" "$file" "$record" \
    || { echo "main-check ${sha:0:12}: WARNING could not build the lander base-status record"; return 0; }
  for line in $(sed -n 's/^host //p' "$CONF"); do
    name=${line%%,*}
    alias=$(printf '%s\n' "$line" | tr , '\n' | sed -n 's/^ssh=//p'); [ -n "$alias" ] || alias=$name
    config=$(printf '%s\n' "$line" | tr , '\n' | sed -n 's/^config=//p')
    [ -n "$config" ] || { echo "main-check ${sha:0:12}: WARNING $name has no config= in $CONF; its gates read M3's base as unknown"; continue; }
    dest=$(ssh -n -o ConnectTimeout=8 -o BatchMode=yes "$alias" ". $(printf %q "$config") && printf %s \"\${LANDER_KNOWN_REDS%/*}\"" 2>/dev/null) \
      || { echo "main-check ${sha:0:12}: WARNING could not read $name's lander.conf ($alias $config); its gates read M3's base as unknown"; continue; }
    [ -n "$dest" ] || { echo "main-check ${sha:0:12}: WARNING $name's lander.conf has no LANDER_KNOWN_REDS; its gates read M3's base as unknown"; continue; }
    ssh -o ConnectTimeout=8 -o BatchMode=yes "$alias" "mkdir -p $(printf %q "$dest/base-status") && cat > $(printf %q "$dest/base-status/$sha.json")" <"$record" 2>/dev/null \
      || echo "main-check ${sha:0:12}: WARNING could not write the base-status record on $name; its gates read M3's base as unknown"
  done
}
while [ -e "$OUT/.pending" ]; do
  rm -f "$OUT/.pending"
  sha=$(git --git-dir="$R" ls-remote origin refs/heads/main | cut -f1)
  [ -n "$sha" ] || { echo "main-check: ls-remote origin main failed in $R; test map NOT refreshed, the next push retries"; exit 1; }
  [ "$(cat "$OUT/last-sha" 2>/dev/null)" = "$sha" ] && continue
  attempt=1
  while :; do
    start=$(date +%s); echo "=== $(date '+%F %T') main-check $sha (attempt $attempt)"
    collect "$sha" && break
    why=$(why_remote); rc=$(grep -o 'rc=[0-9]*' "$OUT/remote.rc" 2>/dev/null | head -1)
    why=${why:-"the run left no reason of its own"}
    # A shard's own note is the most precise reason when it wrote one (rc=75: a shard never completed).
    note=$(cat "$OUT/shards.note" 2>/dev/null)
    if [ "$attempt" -lt 2 ]; then
      echo "WARNING main-check ${sha:0:12}: INCOMPLETE (${rc:-rc=?} ${why}${note:+; $note}); retrying once on $LANDER"
      attempt=2
      continue
    fi
    # Loud on purpose: the record stays stale and a fixed main red keeps refusing unrelated lines until someone reruns
    # this by hand (2026-12-14: rc=128 with no reason refused l-landq-bg-spawn twice on a red that main had fixed).
    echo "WARNING main-check ${sha:0:12}: INCOMPLETE after 2 attempts (${rc:-rc=?} ${why}${note:+; $note}); known reds and test map kept, so every gate reads a stale record until the next push or a manual rerun"
    break
  done
  total=$(cat "$OUT/total" 2>/dev/null)
  # No summary, no run to read: the incomplete case above said why and kept the record, so the next push starts over.
  [ -n "$total" ] || continue
  # The map belongs to the run, not to its reds: installed before they are parsed. Traces from another map are removed.
  # Gates fold rows for files the map lacks into it while this run goes (merge-record.ts): a file landed after $sha would
  # lose its row here and run on every gate again, so the rows recorded after this run started are folded into it first.
  on_lander "O=$(printf %q "$MOUT"); W=$(printf %q "$MWT"); T=\$LANDER_TEST_MAP; mkdir -p \"\$T\" && [ -s \"\$O/dependencies.json\" ] \
    && { [ ! -s \"\$T/dependencies.json\" ] || ! grep -q -- --newer \"\$W/tooling/test-select/merge-record.ts\" 2>/dev/null \
      || (cd \"\$W\" && node tooling/test-select/merge-record.ts --into \"\$O\" --from \"\$T\" --newer) || true; } \
    && for f in dependencies.json results.json; do cp \"\$O/\$f\" \"\$T/\$f.new\" && mv \"\$T/\$f.new\" \"\$T/\$f\"; done \
    && { if [ -s \"\$O/reads.json\" ]; then cp \"\$O/reads.json\" \"\$T/reads.json.new\" && mv \"\$T/reads.json.new\" \"\$T/reads.json\"; else rm -f \"\$T/reads.json\"; fi; } \
    && echo $sha >\"\$T/sha\"" </dev/null || { echo "main-check ${sha:0:12}: test map NOT installed on $LANDER"; continue; }
  sed 's/\x1b\[[0-9;]*m//g' "$OUT/unit-$sha.log" | grep -E '^ FAIL ' | sed -E 's/^ FAIL +(\|?[a-z]+\|? +)?//; s/ +\[ [^]]* \]$//; s/ +[0-9]+ms$//' | grep -E '^[^ ]+\.test\.[cm]?[jt]sx?( > |$)' | sort -u >"$OUT/reds-$sha.txt"
  # Never an empty list from a failed run: 0 reds is written only when the summary itself says nothing failed.
  if ! [ -s "$OUT/reds-$sha.txt" ] && echo "$total" | grep -q failed; then
    echo "main-check ${sha:0:12}: summary says failed but no test id was read ($total); known reds kept"; continue
  fi
  # Known reds rebuilt from this run alone, installed after every complete run even when main moved on (2026-12-07: a
  # carried-forward list grew to 107 rows on a green main). On a newer main the lander rechecks a failing file there.
  # The last nightly system run's reds ride along (main-system.sh): this run checks the unit project only.
  { printf 'main %s %s\nchecked *\n' "$sha" "$(date '+%F %T')"; cat "$OUT/reds-$sha.txt" main-system/reds.txt 2>/dev/null | awk '!seen[$0]++' | sed 's/^/red /'; } >"$OUT/known-reds.next"
  if on_lander '[ -n "${LANDER_KNOWN_REDS:-}" ] && cat >"$LANDER_KNOWN_REDS"' <"$OUT/known-reds.next"; then cp "$OUT/known-reds.next" known-reds.txt
  else echo "main-check: no LANDER_KNOWN_REDS in $LANDER:$LANDER_CONF (tooling/land-queue/setup-lander.sh); known reds not installed"; fi
  # M3 (refusal-drop): the static diagnostics of this sha, written after the known-reds import's seed so the record a
  # consumer imports a tick later keeps them (BaseStatusRules.merge), and copied to every lander's gate.
  publish_diagnostics "$sha"
  prev=$(cat "$OUT/last-sha" 2>/dev/null); green=$(cat "$OUT/last-green" 2>/dev/null)
  new=$( [ -n "$prev" ] && grep -vxF -f "$OUT/reds-$prev.txt" "$OUT/reds-$sha.txt" 2>/dev/null)
  if [ -n "$new" ]; then
    landed=$(git --git-dir="$R" log --format='%h %s' "${green:-$prev}..$sha" 2>/dev/null | head -30)
    msg="main-check: NEW red on main ${sha:0:12} (full unit project, sharded: $total):
$(echo "$new" | head -15)
Landings since the last green run (${green:0:12}):
$landed
Fix or quarantine today (AGENTS.md toolchain 9). Full log: $PWD/$OUT/unit-$sha.log"
    for s in $LEADS; do dshx comm send --quiet --principal main-check "$s" "$msg" >/dev/null 2>&1 || echo "LEAD_NOTICE_FAILED $s"; done
    # One line per new red, written in one append so a concurrent writer never splits a line.
    printf '%s\n' "$new" | sed "s/^/$(date +%H:%M) MAIN-RED /; s/\$/ after ${sha:0:12}/" >"$OUT/main-red.lines"
    [ -n "$NOTIFY" ] && cat "$OUT/main-red.lines" >>"$NOTIFY"
  fi
  [ -s "$OUT/reds-$sha.txt" ] || echo "$sha" >"$OUT/last-green"
  echo "$sha" >"$OUT/last-sha"
  echo "main-check ${sha:0:12}: $(wc -l <"$OUT/reds-$sha.txt" | tr -d ' ') red, $(echo -n "$new" | grep -c .) new, $(( $(date +%s) - start ))s, $total $(cat "$OUT/shards.note")"
  ls -t "$OUT"/unit-*.log 2>/dev/null | tail -n +11 | while read -r f; do s=${f##*unit-}; rm -f "$f" "$OUT/reds-${s%.log}.txt" "$OUT/static-${s%.log}.log" "$OUT/static-${s%.log}.diagnostics"; done
  ls -t "$OUT"/base-status-*.json 2>/dev/null | tail -n +11 | while read -r f; do rm -f "$f"; done
done
