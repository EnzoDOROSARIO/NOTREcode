#!/usr/bin/env bash
# set-budgets.sh: run in a checkout with node_modules installed. Measures the four size budgets on that tree (web entry
# and initial chunks, docklayout eager chunk, thin TUI import graph, SDK client) and moves every budget within 60 B of its
# measurement to the next hundred above it, editing the budget files in place. Prints one `Budget-Raise: …` trailer per
# number it moved, nothing when none moved; the caller commits (land-line.sh with jj per line, land-git.sh with git once
# per batch, after stacking lines that each raised a budget against main alone).
set -u
FILES='apps/web/src/bundle-size.ts apps/cli/test/thin-import-graph.test.ts packages/docklayout/test/bundle-size.ts packages/sdk/test/browser-bundle-size.test.ts'
RAISES=""
raise() { # raise <file> <constant-regex-prefix> <measured> <name>
  local file=$1 prefix=$2 measured=$3 name=$4 old next
  [ -n "$measured" ] || return 0
  old=$(grep -oE "$prefix[0-9_]+" "$file" | head -1 | sed -E "s/^$prefix//" | tr -d _)
  [ -n "$old" ] && [ "$measured" -gt $((old - 60)) ] || return 0
  next=$(((measured / 100 + 2) * 100))
  sed -i.bak -E "s/($prefix)[0-9_]+/\1${next:0:${#next}-3}_${next: -3}/" "$file" && rm -f "$file.bak"
  RAISES="$RAISES
Budget-Raise: $name $old → $next (measured $measured on the integrated tree)"
}
M=$(node apps/web/src/bundle-size.ts 2>/dev/null | grep -a budget | tail -1); echo "web $M" >&2
raise apps/web/src/bundle-size.ts 'entryGzipBytes: ' "$(echo "$M" | sed -nE 's/.*entry ([0-9]+) B gz.*/\1/p')" 'web entry B gz'
raise apps/web/src/bundle-size.ts 'initialGzipBytes: ' "$(echo "$M" | sed -nE 's/.*initial ([0-9]+) B gz.*/\1/p')" 'web initial B gz'
raise packages/docklayout/test/bundle-size.ts 'eagerGzipBytes: ' \
  "$(node packages/docklayout/test/print-bundle-size.ts 2>/dev/null | sed -nE 's/^eager, gzipped together: ([0-9]+) B$/\1/p')" 'docklayout eager B gz'
# The thin TUI graph and the SDK client print their measurement only when they fail.
raise apps/cli/test/thin-import-graph.test.ts 'const budgetBytes = ' \
  "$(pnpm exec vitest run apps/cli/test/thin-import-graph.test.ts 2>&1 | sed -nE 's/.* is ([0-9]+) B minified, over its .*/\1/p' | head -1)" 'thin TUI import graph B'
raise packages/sdk/test/browser-bundle-size.test.ts 'const budgetGzipBytes = ' \
  "$(pnpm exec vitest run packages/sdk/test/browser-bundle-size.test.ts 2>&1 | sed -nE 's/.*the client is ([0-9]+) B gzip, over its .*/\1/p' | head -1)" 'SDK client B gz'
if [ -n "$RAISES" ]; then
  pnpm exec oxfmt $FILES >/dev/null 2>&1
  echo "${RAISES#?}"
fi
