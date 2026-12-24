#!/usr/bin/env bash
# bisect-culprit-stub.sh [<land-git.sh>]: a red batch of four with one bad line. land() is sourced with LAND_SOURCE_ONLY=1
# and runs against fake stage/gates (a gate is red whenever the bad line is in it): the green halves land, only the red
# half recurses, and the isolated line's refusal names it the culprit of the batch it was bisected out of, so the ledger
# says which line sank which batch (owner, 2026-12-20: batch everything, bisect on red, record the culprits).
set -u
LG=${1:-$(cd "$(dirname "$0")/.." && pwd)/land-git.sh}
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
S=$(mktemp -d "${TMPDIR:-/tmp}/bisect-culprit.XXXXXX"); trap 'rm -rf "$S"' EXIT
export HOME=$S G=$S/gates W=$S KR=$S/known-reds.txt
mkdir -p "$G"
node "$(dirname "$LG")/setup-lander.ts" --config "$S/lander.conf" --clone "$S/clone" --wt "$S/wt" --main-wt "$S/main" \
  --gates "$G" --gate-logs "$S/logs" --test-map "$S/map" --known-reds "$KR" --flakes "$S/flakes.txt" \
  --gates-file "$S/gates.jsonl" --shard-hosts "$S/hosts.tsv" >/dev/null
export LANDER_CONFIG=$S/lander.conf
out=$(LAND_SOURCE_ONLY=1 bash -c "
  . '$LG'
  stage() { MEMBERS=(\"\$@\"); echo \"STAGE \$*\"; }; lines_in_tip() { :; }
  gates() { GATETIME=gate; TESTNOTE=; FRAMESNOTE=; case \" \${MEMBERS[*]} \" in *' c '*) FAILGATE=tests FAILLINE='bad.test.ts > breaks'; REDS=tests; return 1 ;; esac; return 0; }
  keep_gate_logs() { echo \"\$G\"; }
  gate_record() { :; }
  kr_drop_passed() { :; }
  kr_reds() { :; }
  regate_on() { false; }
  log_tail() { :; }
  repro_command() { :; }
  git() { echo deadbeef; }
  land a b c d
" 2>&1)
check "the green half a+b lands in one gate" 'echo "$out" | grep -q "VERDICT agent-imp-a READY (git batch of 2)"'
check "the other green line d lands" 'echo "$out" | grep -q "VERDICT agent-imp-d READY (git batch of 1)"'
check "the green half is never bisected" '! echo "$out" | grep -q "^STAGE a$"'
check "c is refused" 'echo "$out" | grep -q "^VERDICT agent-imp-c NOT_PUSHED"'
check "c's refusal names it the culprit of the batch of 4, before the 300-character cut" 'echo "$out" | grep -q "^VERDICT agent-imp-c NOT_PUSHED agent-imp-c culprit-of-batch=4 gate=tests"'
check "a line refused alone, never bisected, is no culprit" '! (LAND_SOURCE_ONLY=1 bash -c ". '"'"'$LG'"'"'; stage() { MEMBERS=(\"\$@\"); }; lines_in_tip() { :; }; gates() { GATETIME=gate; FRAMESNOTE=; FAILGATE=tests; return 1; }; keep_gate_logs() { :; }; gate_record() { :; }; regate_on() { false; }; log_tail() { :; }; repro_command() { :; }; land c" 2>&1 | grep -q culprit)'
# The row of the split batch, by the real gate_record: there before the first half is staged, once, and not printed (the
# queue counts a finished gate per BATCH_FAILED or GATE_RECORD line). ROWS=<rows in gates.jsonl as each batch is staged>.
split() { # split <LAND_PRECHECK>
  rm -f "$S/gates.jsonl"
  LAND_PRECHECK=$1 LAND_SOURCE_ONLY=1 bash -c "
    . '$LG'
    W='$(cd "$(dirname "$LG")/../.." && pwd)'
    stage() { MEMBERS=(\"\$@\"); echo \"ROWS=\$(cat \"\$LANDER_GATES_FILE\" 2>/dev/null | grep -c .) \$*\"; }; lines_in_tip() { :; }
    gates() { TESTNOTE=; FRAMESNOTE=; GATETIME='gate 3m56s (install 0 lint 9 s; cache hits 0; unit selected 4 (record))'
      case \" \${MEMBERS[*]} \" in *' a b '*) FAILGATE=lint FAILLINE='a.ts:1 a finding'; REDS=lint; return 1 ;; esac; FAILGATE=host FAILLINE=stub; return 1; }
    keep_gate_logs() { echo \"\$G\"; }
    log_tail() { echo 'the kept output'; }
    git() { echo deadbeef; }
    land a b
  " 2>&1
}
row=$(split 0); kept=$(cat "$S/gates.jsonl" 2>/dev/null)
check "the row is written before the first half is staged" 'echo "$row" | grep -q "^ROWS=0 a b$" && echo "$row" | grep -q "^ROWS=1 a$"'
check "one row for the split batch" '[ "$(echo "$kept" | grep -c "\"verdict\":\"BATCH_FAILED\"")" = 1 ]'
check "the row names every line, the red step and the kept output" 'echo "$kept" | grep "\"lines\":\[\"a\",\"b\"\]" | grep "\"failGate\":\"lint\"" | grep -q "the kept output"'
check "the row is not printed" '! echo "$row" | grep -q "^GATE_RECORD "'
split 1 >/dev/null
check "a precheck leaves no row" '[ ! -s "$S/gates.jsonl" ]'
# A line withdrawn while its batch is gated: the queue's file names it during the gate WHEN, by the token of FILE. The lines
# of BAD are red; a running gate is never stopped for a withdrawn line.
attach=$S/gates-attach; mkdir -p "$attach"
withdraw() { # withdraw <gate number> <line> <token of the file> <red lines> <batch...>
  rm -f "$attach"/*.withdrawn "$S/regate"
  WHEN=$1 LINE=$2 FILE=$attach/$3.withdrawn BAD=$4 LANDQ_TOKEN=now LAND_SOURCE_ONLY=1 bash -c "
    . '$LG'
    N=0
    stage() { MEMBERS=(\"\$@\"); echo \"STAGE \$*\"; }; lines_in_tip() { :; }
    gates() { N=\$((N + 1)); [ \$N = \$WHEN ] && echo \"\${WORD:-hold} \$LINE\" >\"\$FILE\"
      GATETIME=gate; TESTNOTE=; FRAMESNOTE=; local m; for m in \"\${MEMBERS[@]}\"; do case \" \$BAD \" in *\" \$m \"*) FAILGATE=tests FAILLINE=red; REDS=tests; return 1 ;; esac; done; return 0; }
    keep_gate_logs() { echo \"\$G\"; }; record_split() { :; }; gate_record() { :; }; kr_drop_passed() { :; }; kr_reds() { :; }
    regate_on() { :; }; regate() { echo \"\$*\" >>'$S/regate'; }; regate_rerun_steps() { :; }; log_tail() { :; }; repro_command() { :; }
    git() { echo deadbeef; }
    land \$*
  " withdraw "${@:5}" 2>&1
}
stages() { echo "$1" | grep '^STAGE ' | tr '\n' ';'; }
w=$(withdraw 1 c now c a b c d)
check "a batch of four with one withdrawn is gated again as three" '[ "$(stages "$w")" = "STAGE a b c d;STAGE a b d;" ]'
check "the three land in that one gate" '[ "$(echo "$w" | grep -c "READY (git batch of 3)")" = 3 ]'
check "the withdrawn line ends withdrawn, not refused" '[ "$(echo "$w" | grep "VERDICT agent-imp-c ")" = "VERDICT agent-imp-c WITHDRAWN left out of the next gate" ]'
check "the split names its red step and what it gates again" 'echo "$w" | grep -q "^BATCH_FAILED gate=tests red; gating 3 again without 1 withdrawn$"'
w=$(withdraw 2 d now a a b c d)
check "withdrawn while the first half is gated, it is left out of the second half" '[ "$(stages "$w")" = "STAGE a b c d;STAGE a b;STAGE a;STAGE b;STAGE c;" ]'
w=$(withdraw 1 c now "" a b c d)
check "a green batch with a held line lands nothing of it: the others are gated again" '[ "$(stages "$w")" = "STAGE a b c d;STAGE a b d;" ]'
check "one commit is announced, from the gate without the held line" '[ "$(echo "$w" | grep -c "^LANDED ")" = 1 ] && [ "$(echo "$w" | grep -c "READY (git batch of 3)")" = 3 ]'
check "the held line ends withdrawn, never ready" '[ "$(echo "$w" | grep "VERDICT agent-imp-c ")" = "VERDICT agent-imp-c WITHDRAWN left out of the next gate" ]'
w=$(withdraw 1 a now "" a)
check "a lone held line that is green lands nothing" '! echo "$w" | grep -q "^LANDED " && echo "$w" | grep -q "^VERDICT agent-imp-a WITHDRAWN"'
w=$(WORD=replaced withdraw 1 c now "" a b c d)
check "a green gate lands a replaced line that was in it" 'echo "$w" | grep -q "VERDICT agent-imp-c READY (git batch of 4)"'
w=$(withdraw 1 c older c a b c d)
check "the names of another gate's token count for nothing" '[ "$(stages "$w")" = "STAGE a b c d;STAGE a b;STAGE c d;STAGE c;STAGE d;" ]'
w=$(withdraw 1 a now a a)
check "a lone withdrawn line leaves no reds for a later line of its name" 'echo "$w" | grep -q "^VERDICT agent-imp-a NOT_PUSHED" && ! grep -q "^record" "$S/regate" 2>/dev/null'
w=$(withdraw 9 a now a a)
check "a lone refused line still leaves its reds" 'grep -q "^record --branch a " "$S/regate"'
[ "${STUB_DEBUG:-0}" = 1 ] && echo "$out"
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
