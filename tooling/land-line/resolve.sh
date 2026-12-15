#!/usr/bin/env bash
# resolve.sh <path>: resolve one conflicted file of the working copy with merge-tool.ts through `jj resolve --tool`.
# Exits non-zero, leaving the conflict, when the path is not one it resolves or a side does more than add lines.
set -u
f=${1:?usage: resolve.sh <path>}
HERE=$(cd "$(dirname "$0")" && pwd)
MT=$HERE/merge-tool.ts
# A copy outside a checkout (the lead's) imports `effect` from the repository it resolves in. Both files are copied
# side by side, so the resolver's relative import in merge-tool.ts stays what it is.
if [ ! -e "$HERE/../../node_modules/effect" ]; then
  mkdir -p .tmp/land-line
  cp "$HERE/merge-tool.ts" "$HERE/resolve-conflict.ts" .tmp/land-line/
  MT=$PWD/.tmp/land-line/merge-tool.ts
fi
jj --no-pager --color=never resolve --config 'merge-tools.land-line.program="node"' \
  --config "merge-tools.land-line.merge-args=[\"$MT\", \"\$base\", \"\$left\", \"\$right\", \"\$output\", \"\$path\"]" \
  --tool land-line "root-file:\"$f\"" >/dev/null 2>&1 || exit 1
[ -z "$(jj --no-pager --color=never --ignore-working-copy resolve --list "root-file:\"$f\"" 2>/dev/null)" ] || exit 1
case $f in *.md) pnpm exec oxfmt "$f" >/dev/null 2>&1 ;; esac
exit 0
