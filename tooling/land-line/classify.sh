#!/usr/bin/env bash
# classify.sh <path>: how the landing resolver treats one conflicted path — the one list land-line.sh and the lander share.
# Prints one word:
#   main        take main's side (budgets; pictures and capture-stamps folders, retaken later)
#   main-regen  take main's side, then regenerate once (generated files: research index, scene index, feature map, *.gen.*)
#   line        take the line's side (render-parity recordings, TUI frames: the gate's tests re-run and judge them)
#   merge       a word-level three-way merge (plans, docs, skill references, the legacy flat stamps file when split)
#   stamps      the legacy flat capture-stamps file where the per-group folder exists: split it key by key
#   unhandled   a real conflict: the landing stops and names the file
set -uo pipefail
f=${1:?usage: classify.sh <path>}
budgets='apps/web/src/bundle-size.ts apps/cli/test/thin-import-graph.test.ts packages/docklayout/test/bundle-size.ts packages/sdk/test/browser-bundle-size.test.ts'
case " $budgets " in *" $f "*) echo main; exit 0 ;; esac
case $f in
  *.png | apps/web/artifacts/capture-stamps/*) echo main ;;
  apps/cli/artifacts/render-parity/* | apps/tui/test/__screens__/*) echo line ;;
  .agents/skills/verify-notrecode/references/feature-map.md | tooling/ui-scenes/index.json | docs/research/README.md | *.gen.ts | *.gen.json | */generated/*) echo main-regen ;;
  apps/web/artifacts/capture-stamps.json) [ -d apps/web/artifacts/capture-stamps ] && echo stamps || echo merge ;;
  plans/*.md | docs/*.md | .agents/skills/*.md) echo merge ;;
  *) echo unhandled ;;
esac
