#!/usr/bin/env bash
# run-ab.sh <tree> <hosts-file> <durations-file> <out-dir> <old-shard-unit.sh> <new-shard-unit.ts|sh>
# Runs the OLD shard-unit.sh and the NEW one back to back on the same tree, the same hosts file, the same durations and
# the same selection (SHARD_FILES passes through), then prints both walls, both end spreads and the difference between
# their failing-file sets (the shadow: no failure the old script caught may be missing from the new one).
# Hosts, durations and the remote root come from SHARD_HOSTS_FILE, SHARD_DURATIONS, SHARD_REMOTE_ROOT (shard-unit.ts
# reads them), and an optional SHARD_FILES narrows the selection for a shorter pair.
# The pair measures a scheduler, so it must not run beside a landing: a gate that shares the hosts or the tree makes both
# walls meaningless. Check `landq.sh status` before starting; a pair a landing overlapped is discarded.
# Example (in a checkout copy on the host that will shard, with the old script beside the new one):
#   SHARD_FILES=slow.files bash verification/bench/unit-speed/queue/run-ab.sh "$TREE" hosts.tsv results.json /tmp/ab \
#     .tmp/shard-unit.static.sh tooling/land-shard/shard-unit.ts
set -u
TREE=${1:?usage: run-ab.sh <tree> <hosts-file> <durations-file> <out-dir> <old-shard-unit.sh> <new-shard-unit>}
HOSTS=${2:?hosts file}; DUR=${3:?durations file}; OUT=${4:?out dir}; OLD=${5:?old shard-unit.sh}; NEW=${6:?new shard-unit}
for f in "$TREE" "$HOSTS" "$DUR" "$OLD" "$NEW"; do [ -e "$f" ] || { echo "run-ab: missing $f" >&2; exit 64; }; done
export SHARD_HOSTS_FILE=$HOSTS SHARD_DURATIONS=$DUR
mkdir -p "$OUT"
wall() { sed -nE 's/^sharded ([0-9]+m[0-9]+s).*/\1/p' "$1/shards.note"; }
ends() { sed -nE 's/.*(ends .*spread [0-9]+m[0-9]+s).*/\1/p' "$1/shards.note"; }
fails() { sed 's/\x1b\[[0-9;]*m//g' "$1/tests.log" 2>/dev/null | sed -nE 's/^ *FAIL[^|]*\|[^|]*\| *([^ ]+).*/\1/p' | sort -u; }
run() {
  local script=$1 out=$2 rc
  rm -rf "$out"
  case "$script" in *.ts) node "$script" "$TREE" "$out" --tag ab >"$out.console" 2>&1; rc=$? ;; *) bash "$script" "$TREE" "$out" --tag ab >"$out.console" 2>&1; rc=$? ;; esac
  echo "$rc" >"$out.rc"
  echo "=== $script → $out (rc $(cat "$out.rc"))"
  echo "wall: $(wall "$out" || true)"
  [ -n "$(ends "$out" || true)" ] && echo "$(ends "$out")"
  fails "$out" >"$out.fails"
  echo "failing files: $(wc -l <"$out.fails" | tr -d ' ')"
}
run "$OLD" "$OUT/a"
run "$NEW" "$OUT/b"
echo "=== shadow (a red only in the old run is the regression this pair looks for)"
comm -23 "$OUT/a.fails" "$OUT/b.fails" | sed 's/^/only in old: /'
comm -13 "$OUT/a.fails" "$OUT/b.fails" | sed 's/^/only in new: /'
echo "a rc $(cat "$OUT/a.rc"), b rc $(cat "$OUT/b.rc")"
