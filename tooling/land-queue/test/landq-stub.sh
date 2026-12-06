#!/usr/bin/env bash
# landq-stub.sh: landq.sh against a fake lander (no network): queue states, requeue caps, cancel, stale lock, import.
set -u
LQ=$(cd "$(dirname "$0")/.." && pwd)/landq.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export MAOCODE_FLEET_DIR=$T LANDQ_DIR=$T/q LANDQ_NO_START=1 LANDQ_LANDER=fake LANDQ_POLL=1 PATH=$T/bin:$PATH
mkdir -p "$T/bin" "$T/slow"; : >"$T/main-check.sh"
# The fake lander answers per branch from $T/verdicts/<branch> (a verdict kind), and logs each batch it got.
cat >"$T/bin/ssh" <<EOF
#!/usr/bin/env bash
host=""; for a in "\$@"; do case \$a in -*|ConnectTimeout=*|BatchMode=*|ServerAliveInterval=*) ;; *) host=\$a; break ;; esac; done
cmd="\${*: -1}"
case "\$cmd" in
  true) exit 0 ;;
  "kill -0 "*) [ "\$host" = gonehost ] && exit 255; exit 0 ;;
  *select.note*) [ -e "$T/note_full" ] ;;
  *land-git.lock/pid*) echo kill >>"$T/kills"; exit 0 ;;
  *"git diff"*) for b in \$(cat "$T/full" 2>/dev/null); do case "\$cmd" in *" \$b "*|*" \$b;"*) echo "\$b" ;; esac; done; exit 0 ;;
  *land-git.sh*)
    echo "\$cmd" | sed "s|^bash ~/fleet/bin/land-git.sh ||; s| *\\\$||" >>"$T/batches"
    for b in \${cmd#bash ~/fleet/bin/land-git.sh }; do
      if [ -f "$T/slow/\$b" ]; then n=\$(cat "$T/slow/\$b"); rm -f "$T/slow/\$b"; sleep "\$n"; fi
      k=\$(cat "$T/verdicts/\$b" 2>/dev/null || echo PUSHED); echo "VERDICT agent-imp-\$b \$k detail-\$b"
    done ;;
esac
EOF
printf '#!/bin/sh\nexit 0\n' >"$T/bin/scp"; chmod +x "$T/bin/"*; mkdir -p "$T/verdicts"
pass=0; fail=0; ok() { if eval "$2"; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; fi; }
st() { bash "$LQ" status --all | awk -v b="$1" '$3==b{print $2}' | tail -1; }

out=$(bash "$LQ" enqueue a b c); again=$(bash "$LQ" enqueue a)
ok "enqueue names a seq per line" '[ "$(echo "$out" | grep -c "^QUEUED [0-9]")" = 3 ]'
ok "enqueue of a queued line keeps its seq" 'echo "$again" | grep -q "^QUEUED 1 a (already queued)"'
echo "l" >"$T/land-remote.txt"; bash "$LQ" cancel c >/dev/null
echo "NOT_PUSHED gate=tests first=x.test.ts > t" >"$T/verdicts/b"; echo HOST_FAILED >"$T/verdicts/l"
bash "$LQ" run >/dev/null 2>&1
ok "pushed, refused with the reason, cancelled" '[ "$(st a)" = pushed ] && [ "$(st b)" = refused ] && [ "$(st c)" = cancelled ] && bash "$LQ" status --all | grep -q "NOT_PUSHED gate=tests"'
ok "land-remote.txt lines are imported" '! [ -s "$T/land-remote.txt" ] && grep -q "	l	" "$LANDQ_DIR/ledger.tsv"'
ok "host failure requeued twice, then refused" '[ "$(st l)" = refused ] && [ "$(grep -c "	l	host-failed" "$LANDQ_DIR/ledger.tsv")" = 2 ] && bash "$LQ" status --all | grep -q "host failed three times"'
ok "one batch of the FIFO prefix, in seq order" '[ "$(head -1 "$T/batches")" = "a b l" ]'
ok "the consumer verdicts reach land-queue.log" 'grep -q "VERDICT agent-imp-a PUSHED" "$T/land-queue.log"'

# A consumer that died mid-landing: its lock is taken over and what it left running goes back to the queue.
bash "$LQ" enqueue d >/dev/null; printf '%s\t%s\td\trunning\tx\n' 5 "$(date '+%F %T')" >>"$LANDQ_DIR/ledger.tsv"
mkdir "$LANDQ_DIR/consumer.lock"; echo "999999 $(hostname -s) $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"
ok "status says the dead owner is stale" 'bash "$LQ" status | grep -q "(stale)"'
bash "$LQ" run >/dev/null 2>&1
ok "a stale lock is taken over and its running entry lands" '[ "$(st d)" = pushed ] && grep -q "requeued: consumer 999999" "$LANDQ_DIR/ledger.tsv" && ! [ -d "$LANDQ_DIR/consumer.lock" ]'
# A live consumer: enqueue returns at once, run exits at once.
mkdir "$LANDQ_DIR/consumer.lock"; echo "$$ $(hostname -s) $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"
t0=$(date +%s); bash "$LQ" enqueue e >/dev/null; r=$(bash "$LQ" run)
ok "enqueue and a second consumer never wait on a live one" '[ $(($(date +%s) - t0)) -lt 3 ] && echo "$r" | grep -q "already running" && [ "$(st e)" = queued ]'
ok "cancel refuses nothing queued" '! bash "$LQ" cancel zz >/dev/null'
ok "status --json is JSON" 'bash "$LQ" status --json --all | node -e "JSON.parse(require(\"fs\").readFileSync(0,\"utf8\"))"'
rm -rf "$LANDQ_DIR/consumer.lock"
# Lanes: up to four lines a batch; a line tripping the toolchain rule is gated alone and ends the batch before it.
: >"$T/batches"; echo "f4" >"$T/full"; bash "$LQ" enqueue n1 n2 n3 f4 n5 n6 n7 n8 n9 >/dev/null; bash "$LQ" run >/dev/null 2>&1
ok "full-lane line alone, batches of at most four around it" '[ "$(tr "\n" "|" <"$T/batches")" = "e n1 n2 n3|f4|n5 n6 n7 n8|n9|" ]'
# Heartbeat: a live pid whose heartbeat is older than the stale limit is taken over; an unreachable host at once.
mkdir "$LANDQ_DIR/consumer.lock"; echo "$$ $(hostname -s) $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"; echo $(($(date +%s) - 1000)) >"$LANDQ_DIR/consumer.lock/heartbeat"
ok "a live pid without a heartbeat for 5 min is stale" 'bash "$LQ" status | grep -q "(stale)"'
date +%s >"$LANDQ_DIR/consumer.lock/heartbeat"
ok "a live pid with a fresh heartbeat is not" '! bash "$LQ" status | grep -q "(stale)"'
echo "123 gonehost $(date +%s) landq run" >"$LANDQ_DIR/consumer.lock/owner"
ok "an owner on a host that does not answer is stale at once" 'bash "$LQ" status | grep -q "(stale)"'
rm -rf "${LANDQ_DIR:?}/consumer.lock"
# Budgets: a selection past its budget is ended and requeued; a batch the lander says runs FULL gets the full budget.
echo 4 >"$T/slow/w1"; : >"$T/kills"; LANDQ_MAX_SELECTED=1 bash "$LQ" enqueue w1 >/dev/null; LANDQ_MAX_SELECTED=1 bash "$LQ" run >/dev/null 2>&1
ok "over budget: our land-git group ended, host-failed, then landed on the requeue" 'grep -q "	w1	host-failed	gate over its 1 s budget (selected)" "$LANDQ_DIR/ledger.tsv" && [ "$(st w1)" = pushed ] && [ -s "$T/kills" ]'
echo 3 >"$T/slow/w2"; touch "$T/note_full"; LANDQ_MAX_SELECTED=1 LANDQ_MAX_FULL=30 bash "$LQ" enqueue w2 >/dev/null; LANDQ_MAX_SELECTED=1 LANDQ_MAX_FULL=30 bash "$LQ" run >/dev/null 2>&1; rm -f "$T/note_full"
ok "a FULL run on the lander gets the full budget" '[ "$(st w2)" = pushed ] && ! grep -q "	w2	host-failed" "$LANDQ_DIR/ledger.tsv"'
ok "the running entry names its mode" 'grep -q "	w2	running	batch of 1 on fake mode=selected" "$LANDQ_DIR/ledger.tsv" && grep -q "	f4	running	batch of 1 on fake mode=full" "$LANDQ_DIR/ledger.tsv"'
echo "pass=$pass fail=$fail"; [ $fail = 0 ]
