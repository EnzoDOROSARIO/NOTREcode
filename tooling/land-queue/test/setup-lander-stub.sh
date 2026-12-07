#!/usr/bin/env bash
# setup-lander-stub.sh: the config writer. It refuses a lander config without its required paths, writes every key the
# consumers read (vitestCacheDir, shard hosts, rerun keys), and writes a queue config whose host order is the failover
# order — including a host whose dirs live elsewhere (nothing derives from a home directory).
set -u
S=$(cd "$(dirname "$0")/.." && pwd)/setup-lander.sh
T=$(mktemp -d); export T; trap 'rm -rf "$T"' EXIT
pass=0 fail=0
ok() { if eval "$2"; then echo "ok   $1"; pass=$((pass+1)); else echo "FAIL $1"; fail=$((fail+1)); fi; }
! bash "$S" --config "$T/l.conf" --clone "$T/c" >/dev/null 2>&1
ok "a lander config without its required paths is refused" '[ $? = 0 ]'
bash "$S" --config "$T/lander.conf" --clone "$T/elsewhere/clone" --wt "$T/elsewhere/wt/_lander" --main-wt "$T/elsewhere/wt/_lander-main" \
  --gates "$T/elsewhere/gates" --gate-logs "$T/elsewhere/gate-logs" --test-map "$T/elsewhere/test-map" \
  --known-reds "$T/elsewhere/known-reds.txt" --flakes "$T/elsewhere/flakes.txt" --gates-file "$T/elsewhere/gates.jsonl" \
  --shard-hosts "$T/elsewhere/shard-hosts.tsv" --vitest-cache "$T/elsewhere/vitest-cache" >/dev/null
ok "the lander config carries the dirs-elsewhere layout" '[ -s "$T/lander.conf" ] && grep -q "LANDER_CLONE=\"$T/elsewhere/clone\"" "$T/lander.conf"'
ok "vitestCacheDir is written and exported by name" 'grep -q "LANDER_VITEST_CACHE_DIR=\"$T/elsewhere/vitest-cache\"" "$T/lander.conf"'
ok "the shard hosts list is a config key" 'grep -q "LANDER_SHARD_HOSTS=\"$T/elsewhere/shard-hosts.tsv\"" "$T/lander.conf"'
bash "$S" --queue --config "$T/landq.conf" --fleet "$T/fleet" --state "$T/state" --repo "$T/repo" \
  --main-check "$T/fleet/main-check.sh" --never "emi emi-wsl" \
  --host "elsewhere,ssh=elsewhere,config=/srv/lander.conf,cmd=bash /srv/run-land-git.sh" --host "local,config=$T/lander.conf" >/dev/null
ok "the queue config keeps the host order (failover order)" '[ "$(grep "^host " "$T/landq.conf" | awk "{print \$2}" | cut -d, -f1 | tr "\n" " ")" = "elsewhere local " ]'
ok "a host names its own lander config and command" 'grep -q "^host elsewhere,ssh=elsewhere,config=/srv/lander.conf,cmd=bash /srv/run-land-git.sh" "$T/landq.conf"'
ok "the queue paths are explicit keys" 'grep -q "^fleet=\"$T/fleet\"" "$T/landq.conf" && grep -q "^state=\"$T/state\"" "$T/landq.conf" && grep -q "^repo=\"$T/repo\"" "$T/landq.conf"'
echo "pass=$pass fail=$fail"; [ $fail = 0 ]
