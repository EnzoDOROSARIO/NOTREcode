#!/usr/bin/env bash
# classify.sh <path>: how the landing resolver treats one conflicted path — the one list land-line.sh and the lander share.
# Prints one word:
#   main        take main's side (size budgets)
#   capture     take main's side of a picture or a capture stamp, a deletion included, and drop the line's stamps in that
#               commit: the group reads stale, and main retakes it after the push (tooling/land-queue/retake-main.sh)
#   main-regen  take main's side, then regenerate once (generated files: research index, scene index, feature map, *.gen.*)
#   line        take the line's side (render-parity recordings, TUI frames: the gate's tests re-run and judge them)
#   merge       a three-way merge (plans, docs, skill references, stamps on a still-flat tree)
#   unhandled   a real conflict: the landing stops and names the file
set -uo pipefail
f=${1:?usage: classify.sh <path>}
budgets='apps/web/src/bundle-size.ts apps/cli/test/thin-import-graph.test.ts packages/docklayout/test/bundle-size.ts packages/sdk/test/browser-bundle-size.test.ts'
case " $budgets " in *" $f "*) echo main; exit 0 ;; esac
case $f in
  *.png | *.webp | apps/web/artifacts/capture-stamps/*) echo capture ;;
  apps/cli/artifacts/render-parity/* | apps/tui/test/__screens__/*) echo line ;;
  .agents/skills/verify-notrecode/references/feature-map.md | tooling/ui-scenes/index.json | docs/research/README.md | *.gen.ts | *.gen.json | */generated/*) echo main-regen ;;
  apps/web/artifacts/capture-stamps.json) [ -d apps/web/artifacts/capture-stamps ] && echo unhandled || echo merge ;;
  plans/*.md | docs/*.md | .agents/skills/*.md) echo merge ;;
  *) echo unhandled ;;
esac
