#!/usr/bin/env bash
# One realistic scripted session on a scratch home (no tokens, --port 0), traced, then every span aggregated by name.
# Usage: bash bench/recompute/session.sh [out-dir]   (extra arguments after out-dir are ignored)
# Prints the span table (total ms, calls, median, max per span name) and writes <out-dir>/spans.json.
set -uo pipefail
out="${1:-.tmp/recompute}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
S=(node verification/src/scratch/main.ts)
stamp() { python3 -c 'import time;print(int(time.time()*1000))'; }
timed() { # timed <label> <cmd…>: wall ms of one command, appended to wall.tsv
  local label="$1"; shift
  local t0; t0=$(stamp)
  "$@" >>"$out/cli.log" 2>&1
  local rc=$?
  local t1; t1=$(stamp)
  printf '%s\t%s\t%s\t%s\t%s\n' "$label" "$((t1 - t0))" "$rc" "$t0" "$t1" | tee -a "$out/wall.tsv"
}
: >"$out/wall.tsv"
"${S[@]}" up --json --evidence "$out/evidence" --project "$PWD" >"$out/up.json" || { cat "$out/up.json"; exit 1; }
dir="$(python3 -c 'import json,sys;print(json.loads(open(sys.argv[1]).read().strip().splitlines()[-1])["dir"])' "$out/up.json")"
export MAOCODE_VERIFY_DIR="$dir"
trap '"${S[@]}" down --dir "$dir" >/dev/null 2>&1' EXIT
mao() { "${S[@]}" mao -- "$@"; }
mao plugins enable tracing >>"$out/cli.log" 2>&1 || { echo "tracing not enabled"; tail -5 "$out/cli.log"; exit 1; }

for i in 1 2 3; do timed "mao --help #$i" mao --help; done
for i in 1 2 3; do timed "mao threads list #$i" mao threads list; done
for i in 1 2; do timed "mao doctor #$i" mao doctor; done
timed "threads new" mao threads new "recompute session"
thread="$(mao threads list --json 2>/dev/null | python3 -c 'import json,sys,re;print(re.search(r"\"id\":\s*\"([^\"]+)\"",sys.stdin.read()).group(1))')"
for i in 1 2 3; do timed "turn #$i" mao --resume "$thread" -p "turn $i: summarise the repository"; done
for i in 1 2; do timed "web open thread #$i" "${S[@]}" shot --name "open-$i" --click "recompute session" --viewport desktop; done
timed "mao tui --help" mao tui --help

python3 - "$out" "$dir" <<'EOF'
import collections, glob, json, sqlite3, statistics, sys
out, scratch = sys.argv[1], sys.argv[2]
spans = []
for db in glob.glob(f"{scratch}/**/*.db", recursive=True) + glob.glob(f"{scratch}/**/*.sqlite", recursive=True):
    try:
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        spans += con.execute("SELECT name, start_us, end_us, trace_id, parent_span_id FROM trace_spans").fetchall()
    except sqlite3.Error:
        pass
phases = [line.rstrip("\n").split("\t") for line in open(f"{out}/wall.tsv")]
def table(rows, limit):
    by = collections.defaultdict(list)
    for name, start, end, *_ in rows:
        by[name].append((end - start) / 1000)
    agg = sorted(((sum(v), len(v), statistics.median(v), max(v), k) for k, v in by.items()), reverse=True)
    for a, n, m, x, k in agg[:limit]:
        print(f"  {a:9.1f} ms  n={n:4d}  p50={m:8.2f}  max={x:8.1f}  {k}")
    return agg
print(f"{len(spans)} spans, {len({s[3] for s in spans})} traces")
print("== whole session, by span name")
agg = table(spans, 60)
json.dump([dict(span=k, totalMs=round(a, 1), calls=n, medianMs=round(m, 2), maxMs=round(x, 1)) for a, n, m, x, k in agg], open(f"{out}/spans.json", "w"), indent=1)
traces = collections.defaultdict(list)
for row in spans:
    traces[row[3]].append(row)
roots = collections.defaultdict(list)
for tid, rows in traces.items():
    root = min(rows, key=lambda r: r[1])
    roots[root[0]].append((root[2] - root[1], tid))
for name in ["op config.get", "op profiles.list", "op onboarding.status", "op plugins.list", "op threads.watch", "op runs.start", "op config.resolve", "op installation.doctor"]:
    if not roots[name]:
        continue
    ranked = sorted(roots[name])
    duration, tid = ranked[len(ranked) // 2]
    rows = sorted(traces[tid], key=lambda r: r[1])
    t0 = rows[0][1]
    print(f"== median trace of {name}: {duration / 1000:.1f} ms, {len(rows)} spans")
    for r in rows[:45]:
        print(f"  +{(r[1] - t0) / 1000:8.1f} {(r[2] - r[1]) / 1000:8.1f} ms  {r[0]}")
for label, wall, rc, t0, t1 in phases:
    inside = [s for s in spans if int(t0) * 1000 <= s[1] <= int(t1) * 1000]
    print(f"== {label}: wall {wall} ms rc {rc}, {len(inside)} spans")
    table(inside, 10)
EOF
echo "--- cli.log tail"; tail -15 "$out/cli.log"
