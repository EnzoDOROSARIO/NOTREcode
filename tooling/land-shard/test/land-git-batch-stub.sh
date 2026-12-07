#!/usr/bin/env bash
# land-git-batch-stub.sh [<land-git.sh>]: stages two fleet branches that each raised the same size budget against main
# alone through the lander's own `stage` (sourced with LAND_SOURCE_ONLY=1, in a scratch HOME with a bare origin); both
# also append to the generated research index. The batch must keep both lines, ask for the budget step and one regen
# once, instead of refusing the second as CONFLICTS.
set -u
LG=$(cd "$(dirname "${1:-${MAOCODE_FLEET_DIR:-/Users/astahmer/dev/maocode-threads}/land-git.sh}")" && pwd)/$(basename "${1:-${MAOCODE_FLEET_DIR:-/Users/astahmer/dev/maocode-threads}/land-git.sh}")
S=$(mktemp -d "${TMPDIR:-/tmp}/land-git-budgets.XXXXXX"); trap 'rm -rf "$S"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$S GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q --bare "$S/origin.git"
git init -q -b main "$S/seed" && cd "$S/seed" || exit 1
mkdir -p apps/web/src plugins/a plugins/b docs/research; echo "# Research" >docs/research/README.md
printf 'export const budget = {\n  entryGzipBytes: 100_000,\n  initialGzipBytes: 200_000,\n}\n' >apps/web/src/bundle-size.ts
echo a >plugins/a/x.ts; echo b >plugins/b/x.ts
git add -A && git commit -qm base && git remote add origin "$S/origin.git" && git push -q origin main
for b in a b; do
  git checkout -q -b "$b" main
  echo "$b changed" >"plugins/$b/x.ts"; echo "- note $b" >>docs/research/README.md; git commit -qam "feat: $b"
  n=$([ "$b" = a ] && echo 120_000 || echo 110_000)
  sed -i.bak "s/entryGzipBytes: 100_000/entryGzipBytes: $n/" apps/web/src/bundle-size.ts && rm -f apps/web/src/bundle-size.ts.bak
  git commit -qam "build: size budgets for $b"; git push -q origin "$b"
done
mkdir -p "$S/dev" && git clone -q "$S/origin.git" "$S/dev/maocode"
cd "$S/dev/maocode" || exit 1
out=$(LAND_SOURCE_ONLY=1 LAND_W="$S/wt" bash -c ". '$LG'; stage a b; echo MEMBERS=\${MEMBERS[*]} BUDGETS=\$BUDGETS REGEN=\$REGEN; git -C '$S/wt' show HEAD:apps/web/src/bundle-size.ts" 2>&1)
check "both lines stay in the batch" 'echo "$out" | grep -q "MEMBERS=a b"'
check "no CONFLICTS verdict for the second line" '! echo "$out" | grep -q CONFLICTS'
check "both lines regenerated the research index: no conflict, one regen" 'echo "$out" | grep -q "REGEN=1"'
check "the batch asks for the budget step once" 'echo "$out" | grep -q "BUDGETS=1"'
check "the staged tree takes the incoming budget; set-budgets measures the rest" 'echo "$out" | grep -q "entryGzipBytes: 110_000"'
[ "${STUB_DEBUG:-0}" = 1 ] && echo "$out"
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
