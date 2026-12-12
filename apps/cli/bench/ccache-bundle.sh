#!/usr/bin/env bash
# Runs inside the synced copy remote-test.sh makes: builds the bundle twice (two build ids, like an update) and measures it.
set -euo pipefail

root="$(pwd)"
scratch="${TMPDIR:-$HOME/fleet/tmp-ci}/ccache-r104-$$"
mkdir -p "$scratch"
echo "== build A (the installed build)"
node apps/cli/build.ts --no-binaries --no-web --out-dir "$scratch/dist-a" | sed 's/^/   /'
echo "== build B (what notre-update builds next: a new NOTRE_BUILD_ID)"
node apps/cli/build.ts --no-binaries --no-web --out-dir "$scratch/dist-b" | sed 's/^/   /'
echo "== bundle A/B"
SCRATCH="$scratch" node -e '
const fs = require("node:fs")
const root = process.env.SCRATCH
for (const side of ["a", "b"]) {
  const dir = root + "/dist-" + side
  const file = dir + "/notre.mjs"
  console.log("   build " + side, file, fs.statSync(file).size + " bytes,", fs.statSync(file).mtime.toISOString())
}
' 2>/dev/null || true
echo "== measure"
python3 apps/cli/bench/ccache-bundle.py --bundle "$scratch/dist-a/notre.mjs" --rebuild-bundle "$scratch/dist-b/notre.mjs" --root "$scratch/run" --runs 10
echo "== measure the built-in behavior (the feature itself, not the env knob)"
python3 apps/cli/bench/ccache-bundle.py --mode feature --bundle "$scratch/dist-a/notre.mjs" --root "$scratch/run-feature" --runs 10
echo "== done; scratch kept at $scratch"
