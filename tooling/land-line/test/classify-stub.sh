#!/usr/bin/env bash
# classify-stub.sh: the one list both resolvers share. Every row the land-line README names, plus the two that stopped
# the queue on 2026-12-07 (a plans row both lines added merges; a hand-edited skill reference is markdown, not a stop).
set -u
C=$(cd "$(dirname "$0")/.." && pwd)/classify.sh
pass=0 fail=0
check() { if [ "$(bash "$C" "$1")" = "$2" ]; then echo "ok   $1 → $2"; pass=$((pass + 1)); else echo "FAIL $1 → $(bash "$C" "$1") (want $2)"; fail=$((fail + 1)); fi; }
check apps/web/src/bundle-size.ts main
check plugins/docklayout/test/bundle-size.ts main
check apps/web/artifacts/capture-stamps/panel.x.txt capture
check apps/web/artifacts/scene-x-1280-dark.webp capture
check apps/web/artifacts/generated/panel-x-phone.png capture
# A pre-split line must not resurrect the flat file or call a private Python resolver.
cd "$(dirname "$C")/../.." || exit 1
check apps/web/artifacts/capture-stamps.json unhandled
check apps/cli/artifacts/render-parity/foo.txt line
check apps/tui/test/__screens__/flow-awake-80x24.txt line
check research/README.md main-regen
check tooling/ui-scenes/index.json main-regen
check packages/sdk/src/generated/operations.ts main-regen
check apps/cli/src/exposed/builtin-operations.gen.ts main-regen
check plans/31-deferred.md merge
check plans/work/README.md merge
# Every Markdown goes through the resolver now, READMEs and VISION.md included (they were UNHANDLED, and 9 + 8 ledger
# rows name one); a snapshot is a capture like a picture.
check VISION.md merge
check README.md merge
check plugins/integration-queue/README.md merge
check apps/web/artifacts/scene-x-1280-dark.snap capture
check docs/reference/commands.md merge
check .agents/skills/verify-notrecode/references/feature-map.md main-regen
check apps/web/test/copy-guard.test.ts unhandled
check plugins/a/src/main.ts unhandled
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
