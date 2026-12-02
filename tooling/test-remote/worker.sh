#!/usr/bin/env bash
set -euo pipefail
umask 077

cache=${XDG_CACHE_HOME:-"$HOME/.cache"}/maocode/test-remote
mkdir -p -- "$cache"
export CI=1
lock_hash=$(sha256sum pnpm-lock.yaml)
lock_hash=${lock_hash%% *}
# Reusing pnpm's linked layout is safe only for the same toolchain, lockfile and workspace manifests.
fingerprint=$(
  {
    printf '%s\n' "$lock_hash" "$(node -p 'process.version + process.platform + process.arch')" "$(pnpm --version)"
    sha256sum pnpm-workspace.yaml
    find . -name node_modules -prune -o -type f -name package.json -print0 | sort -z | xargs -0 sha256sum
  } | sha256sum
)
archive=$cache/modules-${fingerprint%% *}.tar
exec 9>"$cache/dependencies.lock"
flock 9
# A build killed before its `mv` leaves the temporary archive behind, and nothing else ever collects it. Prune the stale
# ones under this lock, and only them: a direct regular file named exactly `install.` plus the eight characters `mktemp`
# writes, older than twelve hours so a live build keeps its own, never through a symlink, and never outside this cache.
find "$cache" -maxdepth 1 -type f -name 'install.????????' -mmin +720 -delete
if [[ -f "$archive" ]]; then
  printf '[remote] node_modules cache hit (%s)\n' "${lock_hash:0:12}"
  tar -xf "$archive"
else
  printf '[remote] node_modules cache miss (%s)\n' "${lock_hash:0:12}"
  pnpm install --frozen-lockfile --prefer-offline --store-dir "$cache/store"
  pending=$(mktemp -- "$cache/install.XXXXXXXX")
  trap 'rm -f -- "$pending"' EXIT
  find . -type d -name node_modules -prune -print0 | tar -cf "$pending" --null -T -
  mv -- "$pending" "$archive"
  trap - EXIT
  # Keep just the newest complete linked tree. The pnpm store still deduplicates downloads across lockfiles.
  for previous in "$cache"/modules-*.tar; do
    if [[ "$previous" != "$archive" ]]; then rm -f -- "$previous"; fi
  done
fi
exec 9>&-

project=$1
shift
# Hold this machine awake while the shard runs. The tool that does it is argv, not a shell string, so worker.ts builds the
# prefix and this shell reads its words NUL-separated and runs them in front of vitest. Nothing watches a pid and nothing
# sets a timer: the hold lasts exactly as long as the shard, and the cancel that kills the shard's process group takes the
# inhibitor with it.
keep_awake=()
mapfile -d '' -t keep_awake < <(node tooling/test-remote/worker.ts keep-awake \
  "$(command -v systemd-inhibit || true)" "$(command -v caffeinate || true)")
exec "${keep_awake[@]}" node node_modules/vitest/vitest.mjs run --project "$project" --maxWorkers=2 "$@"
