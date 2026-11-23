#!/usr/bin/env bash
# Ships the repo to a VPS over SSH and (re)starts the systemd unit. Needs Node >= 24.11 and pnpm on the host.
set -euo pipefail
host="${MAOCODE_VPS_HOST:?set MAOCODE_VPS_HOST=user@host}"
root="$(cd "$(dirname "$0")/../../.." && pwd)"
rsync -az --delete --exclude node_modules --exclude .jj --exclude .git --exclude '*.db' "$root/" "$host:/opt/maocode/"
ssh "$host" 'cd /opt/maocode && pnpm install --frozen-lockfile --prod=false --filter @maocode/poc-deploy-cloudflare... \
  && install -m 644 poc/deploy-cloudflare/deploy/maocode-threads.service /etc/systemd/system/maocode-threads.service \
  && systemctl daemon-reload && systemctl enable --now maocode-threads && systemctl restart maocode-threads \
  && for attempt in 1 2 3 4 5 6 7 8 9 10; do curl -fsS http://127.0.0.1:3000/health && exit 0; sleep 1; done; journalctl -u maocode-threads -n 50; exit 1'
