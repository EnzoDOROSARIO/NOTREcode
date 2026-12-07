#!/usr/bin/env bash
# setup-lander.sh <ssh-host|local> [clone-url]: the documented repair step behind a probe that says `no-clone` or
# `no-node-pnpm`. Makes the lander layout any queue host expects (~/fleet/bin, ~/fleet/wt, ~/fleet/gate-logs,
# ~/fleet/test-map), copies this checkout's land-git.sh there, and clones ~/dev/maocode when it is missing. Each fleet host
# has its own ssh alias to GitHub, so the clone URL is the host's own (e.g. `git@github.com-maocode:astahmer/maocode.git`
# on cachyos); node and pnpm come from the host's nix profile and are reported, never installed here.
set -uo pipefail
HOST=${1:?usage: setup-lander.sh <ssh-host|local> [clone-url]}
URL=${2:-}
HERE=$(cd "$(dirname "$0")" && pwd)
remote() { if [ "$HOST" = local ]; then bash -c "$1"; else ssh -o ConnectTimeout=8 -o BatchMode=yes "$HOST" "$1"; fi; }
echo "setup-lander: $HOST"
remote 'mkdir -p ~/fleet/bin ~/fleet/wt ~/fleet/gate-logs ~/fleet/test-map'
scp -q "$HERE/land-git.sh" "$HOST:fleet/bin/land-git.sh.new" 2>/dev/null \
  && remote 'mv ~/fleet/bin/land-git.sh.new ~/fleet/bin/land-git.sh && chmod +x ~/fleet/bin/land-git.sh' \
  && echo "  land-git.sh installed"
if ! remote 'test -d ~/dev/maocode' >/dev/null 2>&1; then
  if [ -z "$URL" ]; then
    echo "  no clone: pass the host's own clone URL, e.g. setup-lander.sh $HOST git@github.com-maocode:astahmer/maocode.git"
    exit 1
  fi
  remote "git clone -q '$URL' ~/dev/maocode" && echo "  cloned ~/dev/maocode"
fi
remote 'command -v node >/dev/null && command -v pnpm >/dev/null || echo "  missing node/pnpm: install them on this host (nix apply), then rerun the probe"'
echo "  probe: LANDQ_LANDERS=\"$HOST\" landq.sh landers"
