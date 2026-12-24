#!/usr/bin/env bash
# moved-main-stub.sh [<land-git.sh>|-] [<part>...]: a line green alone is gated again on a main another line moved, and the
# passes both earned before must not carry it over a red only the two make together. One line changes a value, the other
# holds a test of the old one: git merges them without a conflict and each is green alone.
# Real: git, stage(), land(), the unit step with its selection, the signed per-file cache with a key and a store of its own,
# Vitest and an install of the scratch tree's own. Stand-ins: every other gate step, the triage of a red (it would install
# main beside the gate), the gate record, and the queue's own push and its decision to gate again
# (plugins/integration-queue's tests).
# The last two parts plant the fault each case is there for, and the red line lands: a case that stays green under its
# fault would prove nothing.
# The parts share nothing, so the test runs them side by side; without one all run.
set -u
PARTS=" ${*:2} "; want() { [ "$PARTS" = "  " ] || case "$PARTS" in *" $1 "*) ;; *) return 1 ;; esac; }
Q=$(cd "$(dirname "$0")/.." && pwd); LG=${1:--}; [ "$LG" = - ] && LG=$Q/land-git.sh
CHECKOUT=$(cd "$Q/../.." && pwd)
export REAL_NODE; REAL_NODE=$(command -v node)
PNPM=$(command -v pnpm) PNPM_HOME_DIR=$HOME STORE=$(cd "$CHECKOUT" && pnpm store path) || exit 1
# This machine's own store and key are none of this gate's: a pass earned here must not reach them.
for v in $(compgen -e | grep '^NOTRECODE_CACHE_'); do unset "$v"; done
. "$Q/test/warm-lander.sh"
# On the disk of pnpm's store, so the install links its files: /tmp is memory on a Linux host. What a killed run left goes.
find /var/tmp -maxdepth 1 -name 'notrecode-moved-main.*' -mmin +120 -exec rm -rf {} + 2>/dev/null
T=$(cd "$(mktemp -d /var/tmp/notrecode-moved-main.XXXXXX)" && pwd -P) || exit 1
trap 'rm -rf "$T"' EXIT; trap 'exit 143' INT TERM
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
warm_lander_start "$T/lander" || exit 1
mkdir -p "$T/bin"; fake_timeout "$T/bin" "$LG" || exit 1; export PATH=$T/bin:$PATH
# pnpm would check the scratch tree's packages first; the gate asks it for Vitest only.
cat >"$T/bin/pnpm" <<'SH'
#!/usr/bin/env bash
[ "$1 $2" = "exec vitest" ] || exit 64
shift 2; exec node node_modules/vitest/vitest.mjs "$@"
SH
chmod +x "$T/bin/pnpm"

# sources: the files of this checkout the scratch tree has: what the gate's tools import, and every package.json, which
# pnpm compares with the lockfile. No tests: the tree has three small ones of its own.
sources() {
  git -C "$CHECKOUT" ls-files tooling packages plugins patches pnpm-lock.yaml pnpm-workspace.yaml .npmrc .node-version | grep -vE '/(test|artifacts)/'
  git -C "$CHECKOUT" ls-files package.json '*/package.json' | grep -E '^package\.json$|/(test|artifacts)/|^(apps|deploy|docs|poc|verification)/'
}
# install_packages: the scratch tree's own packages, from the host's store and without the network. No link of the tree
# leads out of it: the gate, its install and Vitest write and delete under node_modules, and through a link they would do
# so in this checkout while other runs use it (2026-12-24: two runs deleted its packages). Its `@notrecode/*` are then the
# tree's own sources too. The lockfile is the one this checkout was installed from, so pnpm need not ask the registry.
install_packages() {
  local out
  HOME=$PNPM_HOME_DIR CI=1 "$PNPM" install --offline --frozen-lockfile --ignore-scripts --config.trustLockfile=true --store-dir "$STORE" \
    --reporter=append-only --filter '@notrecode/project-checks...' --filter . >"$S/install.log" 2>&1 || { tail -n 20 "$S/install.log"; exit 1; }
  out=$(find . -type l -lname '/*' | head -n 3)
  [ -z "$out" ] || { echo "moved-main-stub: links out of the scratch tree: $out" >&2; exit 1; }
}
commit() { git add -A && git commit -qm "$1"; } # commit <message>
line() { git checkout -q main && git checkout -q -b "$1"; } # line <branch>
# asserts <name> <matcher> <title>: a test of src/<name>.ts
asserts() { printf "import { expect, test } from 'vitest'\nimport { %s } from './%s.ts'\ntest('%s', () => expect(%s).%s)\n" "$1" "$1" "$3" "$1" "$2"; }

# scratch <name> [<sed script for tooling/cache/closure.ts>]: a repository with a remote, a lander and main-check's record
scratch() {
  S=$T/$1 W=$T/$1/x/wt G=$T/$1/gates; mkdir -p "$S/x/map"
  git init -q --bare -b main "$S/origin.git" && git init -q -b main "$S/dev" && cd "$S/dev" || exit 1
  git remote add origin "$S/origin.git"
  sources >"$S/sources" && tar -C "$CHECKOUT" -cf - -T "$S/sources" | tar -xf - || exit 1
  if [ -n "${2:-}" ]; then
    sed "$2" tooling/cache/closure.ts >"$S/closure.ts"
    ! cmp -s "$S/closure.ts" tooling/cache/closure.ts || { echo "moved-main-stub: the planted fault changed nothing in closure.ts" >&2; exit 1; }
    mv "$S/closure.ts" tooling/cache/closure.ts
  fi
  echo node_modules >.gitignore; echo '{"keys":[]}' >tooling/cache/trusted-keys.json
  cat >vitest.config.ts <<'TS'
import { defineConfig } from 'vitest/config'
const setupFiles = process.env.NOTRECODE_TRACE_READS === '1' ? ['./tooling/vitest/trace-reads.ts'] : []
export default defineConfig({
  cacheDir: 'node_modules/.vitest',
  test: {
    experimental: { recordDependencies: true },
    projects: [{ test: { name: 'unit', isolate: false, pool: 'threads', maxWorkers: 1, setupFiles, include: ['src/*.test.ts'] } }],
  },
})
TS
  mkdir src; echo 'export const value = 1' >src/value.ts; echo 'export const other = 1' >src/other.ts
  asserts value 'toBeGreaterThan(0)' 'any value' >src/value.test.ts; asserts other 'toBeGreaterThan(0)' 'any other' >src/other.test.ts
  install_packages
  cat >"$S/cache.env" <<ENV
NOTRECODE_CACHE_DIR=$S/store
NOTRECODE_CACHE_SIGNER_FILE=$S/signer.json
ENV
  (set -a; . "$S/cache.env"; node tooling/cache/main.ts keygen --name scratch && node tooling/cache/main.ts enroll --write) >"$S/keys.log" 2>&1 || { cat "$S/keys.log"; exit 1; }
  commit base; git push -q origin main; git clone -q "$S/origin.git" "$S/clone"
  (warm_lander "$Q/setup-lander.ts" --config "$S/conf/lander.conf" --clone "$S/clone" --wt "$W" --main-wt "$S/x/main" \
    --gates "$G" --gate-logs "$S/logs" --test-map "$S/x/map" --known-reds "$S/x/known-reds.txt" --flakes "$S/x/flakes.txt" \
    --gates-file "$S/x/gates.jsonl" --shard-hosts "$S/x/hosts.tsv" --cache-env "$S/cache.env") >/dev/null || exit 1
  git -C "$S/clone" worktree add -q --detach "$W" origin/main || exit 1
  # The gate's worktree is where the packages are used from here on. pnpm's links are relative, so they move along.
  find . -name node_modules -type d -prune >"$S/installed"
  while read -r dir; do mkdir -p "$W/${dir%/*}" && mv "$dir" "$W/$dir" || exit 1; done <"$S/installed"
  (cd "$W" && node node_modules/vitest/vitest.mjs run --project unit) >"$S/record.log" 2>&1 || { cat "$S/record.log"; exit 1; }
  find "$W/node_modules/.vitest/" -name dependencies.json -exec cp {} "$S/x/map/" \;
  [ -s "$S/x/map/dependencies.json" ] || { echo "moved-main-stub: Vitest left no record" >&2; exit 1; }
}

# gate <branch> [<shell>] → $out: the real land() of one line, with its unit step for a gate, after <shell>
gate() {
  rm -rf "$G"; mkdir -p "$G"
  out=$(SETUP=${2:-} LAND_NO_SHARD=1 LANDER_CONFIG=$S/conf/lander.conf LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$G bash -c '. "$1"; . "$WARM_LANDER_TEST/warm-lander.sh"; lander_quick; shift
    GATETIME=gate TESTNOTE="" NOTESNOTE=""; gate_record() { :; }
    gates() {
      tests_step && return 0
      FAILGATE=tests REDS=tests FAILLINE=$(failing_ids tests "$G/tests.log" | paste -sd, -); return 1
    }
    eval "$SETUP"; land "$@"' _ "$LG" "$1" 2>&1 9>&-)
  # What each gate said and wrote, printed when a check fails.
  { echo "--- gate $1"; echo "$out"; tail -n 30 "$G"/select.json "$G"/select.err "$G"/select.note "$G"/cache-plan.json "$G"/cache-plan.err "$G"/tests.log; } >>"$S/gates.log" 2>&1
}
ready() { echo "$1" | grep -q "^VERDICT agent-imp-$2 READY" && echo "$1" | grep -q '^LANDED '; } # ready <output> <branch>
refused() { echo "$out" | grep -q "^VERDICT agent-imp-$1 NOT_PUSHED .*gate=tests .*first=$2" && ! echo "$out" | grep -q '^LANDED '; } # refused <branch> <test>
push() { git -C "$W" push -q origin "$(echo "$out" | sed -n 's/^LANDED [^ ]* //p'):main"; } # what the queue does with a LANDED line
# listed <file> <field>: a list of the gate's JSON answer, sorted, on one line
listed() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n").pop())[process.argv[2]].toSorted().join(" "))' "$G/$1" "$2"; }

# The value's line lands first; the other line brings the test of the old value itself.
own_test() {
  line value; echo 'export const value = 2' >src/value.ts; commit value
  line test; asserts value 'toBe(1)' 'the old value' >src/old.test.ts; echo 'export const other = 2' >src/other.ts; commit test
  git push -q origin value test
  gate test; ALONE=$out ALONERAN=$(listed cache-plan.json missFiles)
  gate test; AGAINRAN=$(listed cache-plan.json missFiles)
  gate value; PEER=$out; push
}
# The other way round: the test lands first, and nothing the value's line ran before names it.
peer_test() {
  line test; asserts value 'toBe(1)' 'the old value' >src/old.test.ts; commit test
  line value; echo 'export const value = 2' >src/value.ts; echo 'export const other = 2' >src/other.ts; commit value
  git push -q origin value test
  gate value; ALONE=$out ALONERAN=$(listed cache-plan.json missFiles) ALONESEL=$(listed select.json files); cp "$G/select.json" "$S/select.kept"
  gate test; PEER=$out; push
}

if want own; then
scratch own; own_test; gate test
check "the line with the test is green alone, and its tests ran" 'ready "$ALONE" test && [ "$ALONERAN" = "src/old.test.ts src/other.test.ts" ]'
check "gated again while main stands still it runs nothing: its passes were stored" '[ -z "$AGAINRAN" ]'
check "the value's line is green alone and on main" 'ready "$PEER" value && [ "$(git -C "$S/origin.git" show main:src/value.ts)" = "export const value = 2" ]'
check "on the moved main the line is refused at the unit step, by its own test" 'refused test src/old.test.ts'
check "that test ran: its stored pass was not served" 'case " $(listed cache-plan.json missFiles) " in *" src/old.test.ts "*) ;; *) false ;; esac'
check "the unrelated test beside it was selected and still served from its pass" 'case " $(listed select.json files) " in *" src/other.test.ts "*) [ "$(listed cache-plan.json missFiles)" = src/old.test.ts ] ;; *) false ;; esac'
fi

if want peer; then
scratch peer; peer_test; gate value
check "the value's line is green alone, with two tests and no other to run" 'ready "$ALONE" value && [ "$ALONERAN" = "src/other.test.ts src/value.test.ts" ] && [ "$ALONESEL" = "$ALONERAN" ]'
check "the test's line is green alone and on main" 'ready "$PEER" test && git -C "$S/origin.git" cat-file -e main:src/old.test.ts'
check "on the moved main the line is refused at the unit step, by the other line's test" 'refused value src/old.test.ts'
check "the selection was asked again and names that test" '[ "$(listed select.json files)" = "src/old.test.ts src/other.test.ts src/value.test.ts" ]'
check "the two tests it ran alone were still served from their passes" '[ "$(listed cache-plan.json missFiles)" = src/old.test.ts ]'
fi

if want key; then
scratch key 's/\[\.\.\.paths\]\.sort()/[...paths].filter(path => path !== "src\/value.ts").sort()/'
own_test; gate test
check "with the moved module left out of the key, the old pass is served and the red line lands" 'ready "$out" test && [ -z "$(listed cache-plan.json missFiles)" ]'
fi

if want selection; then
scratch selection; peer_test
gate value 'eval "warm_$(declare -f node)"; node() { case "$*" in *tooling/test-select/main.ts*) cat "'"$S"'/select.kept" ;; *) warm_node "$@" ;; esac; }'
check "with the selection of the gate before, nobody runs the other line's test and the red line lands" 'ready "$out" value && [ "$(listed select.json files)" = "$ALONESEL" ]'
fi

[ "$fail" = 0 ] || cut -c1-600 "$T"/*/gates.log
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
