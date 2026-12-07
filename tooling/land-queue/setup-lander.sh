#!/usr/bin/env bash
# setup-lander.sh — writes the two config files nothing else guesses paths from. Run it on the host that will be a
# lander (or over ssh) for its `lander.conf`, and once on the queue host for its `landq.conf`. Every path is an explicit
# flag: no home, fleet folder or clone is assumed, and a file written once is what land-git, shard-unit, rerun-alone and
# landq read. Optional keys left unset mean "feature off" (e.g. no vitestCacheDir = no persistent cache).
#
#   setup-lander.sh --config <path> --clone <dir> --wt <dir> --main-wt <dir> --gates <dir> --gate-logs <dir> \
#     --test-map <dir> --known-reds <file> --flakes <file> --gates-file <file> --shard-hosts <file> \
#     [--vitest-cache <dir>] [--cache-env <file>] [--shard-remote-root <dir>] [--shard-remote-path <PATH>] \
#     [--shard-remote-tmp <dir>]
#
#   setup-lander.sh --queue --config <path> --fleet <dir> --state <dir> --repo <dir> \
#     [--delete-landed <file>] [--main-check <file>] [--stats-cmd <command>] [--never "emi emi-wsl"] \
#     --host <name>[,ssh=<alias>][,config=<lander.conf>][,cmd=<command>] ...   (one --host per candidate, in order)
set -uo pipefail
mode=lander
out=""; declare -A v=()
while [ $# -gt 0 ]; do
  case $1 in
    --queue) mode=queue; shift ;;
    --config) out=${2:?}; shift 2 ;;
    --host) hosts+=("${2:?}"); shift 2 ;;
    --*) key=${1#--}; v[$key]=${2:?}; shift 2 ;;
    *) echo "setup-lander: unknown argument $1" >&2; exit 64 ;;
  esac
done
[ -n "$out" ] || { echo "setup-lander: --config <path> is required" >&2; exit 64; }
if [ "$mode" = lander ]; then
  need="clone wt main-wt gates gate-logs test-map known-reds flakes gates-file shard-hosts"
  for k in $need; do [ -n "${v[$k]:-}" ] || { echo "setup-lander: --$k is required on a lander (run this on the host it describes)" >&2; exit 64; }; done
  mkdir -p "$(dirname "$out")"
  {
    echo "# lander.conf — written by setup-lander.sh $(date '+%F %T'); read by land-git.sh, shard-unit.sh, rerun-alone.sh."
    echo "LANDER_CLONE=\"${v[clone]}\""
    echo "LANDER_WT=\"${v[wt]}\""
    echo "LANDER_MAIN_WT=\"${v[main-wt]}\""
    echo "LANDER_GATES=\"${v[gates]}\""
    echo "LANDER_GATE_LOGS=\"${v[gate-logs]}\""
    echo "LANDER_TEST_MAP=\"${v[test-map]}\""
    echo "LANDER_KNOWN_REDS=\"${v[known-reds]}\""
    echo "LANDER_FLAKES=\"${v[flakes]}\""
    echo "LANDER_GATES_FILE=\"${v[gates-file]}\""
    echo "LANDER_SHARD_HOSTS=\"${v[shard-hosts]}\""
    [ -n "${v[vitest-cache]:-}" ] && echo "LANDER_VITEST_CACHE_DIR=\"${v[vitest-cache]}\""
    [ -n "${v[cache-env]:-}" ] && echo "LANDER_CACHE_ENV=\"${v[cache-env]}\""
    [ -n "${v[shard-remote-root]:-}" ] && echo "LANDER_SHARD_REMOTE_ROOT=\"${v[shard-remote-root]}\""
    [ -n "${v[shard-remote-path]:-}" ] && echo "LANDER_SHARD_REMOTE_PATH=\"${v[shard-remote-path]}\""
    [ -n "${v[shard-remote-tmp]:-}" ] && echo "LANDER_SHARD_REMOTE_TMP=\"${v[shard-remote-tmp]}\""
  } >"$out"
  mkdir -p "$(dirname "${v[gates]}")" 2>/dev/null || true
  echo "setup-lander: wrote $out"
  exit 0
fi
need="fleet state repo"; for k in $need; do [ -n "${v[$k]:-}" ] || { echo "setup-lander --queue: --$k is required" >&2; exit 64; }; done
[ ${#hosts[@]} -gt 0 ] || { echo "setup-lander --queue: at least one --host is required" >&2; exit 64; }
mkdir -p "$(dirname "$out")"
{
  echo "# landq.conf — written by setup-lander.sh $(date '+%F %T'); read by landq.sh. Hosts are candidates in order."
  echo "fleet=\"${v[fleet]}\""
  echo "state=\"${v[state]}\""
  echo "repo=\"${v[repo]}\""
  [ -n "${v[delete-landed]:-}" ] && echo "delete_landed=\"${v[delete-landed]}\""
  [ -n "${v[main-check]:-}" ] && echo "main_check=\"${v[main-check]}\""
  [ -n "${v[stats-cmd]:-}" ] && echo "stats_cmd=\"${v[stats-cmd]}\""
  [ -n "${v[never]:-}" ] && echo "never=\"${v[never]}\""
  for h in "${hosts[@]}"; do echo "host $h"; done
} >"$out"
echo "setup-lander: wrote $out ($(printf '%s\n' "${hosts[@]}" | wc -l | tr -d ' ') candidate(s))"
