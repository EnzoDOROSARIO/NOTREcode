#!/usr/bin/env bash
# Ships the repo to a VPS over SSH and (re)starts the systemd unit. Needs Node >= 24.11 and pnpm on the host.
# Environment: MAOCODE_VPS_HOST=user@host (required), MAOCODE_VPS_PORT=7340 (the server.port in the installation config).
set -euo pipefail
host="${MAOCODE_VPS_HOST:?set MAOCODE_VPS_HOST=user@host}"
port="${MAOCODE_VPS_PORT:-7340}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
rsync -az --delete --exclude node_modules --exclude .jj --exclude .git --exclude '*.db' --exclude '*.db-*' --exclude dist "$root/" "$host:/opt/maocode/"
ssh "$host" "cd /opt/maocode && pnpm install --frozen-lockfile --prod=false --filter @maocode/deploy... \
  && install -m 644 deploy/scripts/maocode-threads.service /etc/systemd/system/maocode-threads.service \
  && systemctl daemon-reload && systemctl enable maocode-threads && systemctl restart maocode-threads \
  && for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do \
       code=\$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port}/" || true); \
       [ \"\${code:-000}\" != '000' ] && break; sleep 1; \
     done; \
     code=\$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port}/" || true); \
     [ \"\${code:-000}\" = '000' ] && { journalctl -u maocode-threads -n 50 --no-pager; exit 1; }; exit 0"
