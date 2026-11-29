#!/usr/bin/env bash
# One run of the spawn-cache benchmark on the named route: a headless Vibe turn that reads three fixture files and
# answers in eight lines, so it makes two model requests. Prints the JSON line this run's export carried.
set -uo pipefail

dir="${1:?usage: run.sh <dir> <label>}"
label="${2:?usage: run.sh <dir> <label>}"
model="${VIBE_BENCH_MODEL:-deepseek-v4-1-flash-1017}"

rm -rf "$dir" && mkdir -p "$dir"
cp -r /tmp/sc-bench/run/fixture "$dir/fixture"

started=$(python3 -c 'import time;print(int(time.time()*1000))')
(
  cd "$dir" &&
    vibe -p 'Read fixture/a.txt, fixture/b.txt and fixture/c.txt, then answer in exactly eight lines summarising the three files by their line counts.' \
      --output streaming --output-dir "$dir/out" --model "$model" >"$dir/stream.log" 2>&1
)
code=$?
ended=$(python3 -c 'import time;print(int(time.time()*1000))')

python3 - "$dir/out/export.json" "$label" "$code" "$started" "$ended" <<'PY'
import json, sys
path, label, code, started, ended = sys.argv[1:6]
try:
    exported = json.load(open(path))
except Exception:
    exported = {}
usage = exported.get("usage") or {}
print(json.dumps({
    "label": label,
    "exit": int(code),
    "startedAt": int(started),
    "endedAt": int(ended),
    "wallMs": int(ended) - int(started),
    "inputTokens": usage.get("input_tokens") or 0,
    "cachedTokens": usage.get("cached_input_tokens") or 0,
    "outputTokens": usage.get("output_tokens") or 0,
    "costUsd": exported.get("cost_usd") or 0,
    "stopReason": exported.get("stop_reason"),
    "sessionId": exported.get("session_id"),
}))
PY
