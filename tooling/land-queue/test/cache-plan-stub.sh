#!/usr/bin/env bash
# cache-plan-stub.sh [<land-git.sh>]: a FULL-refused gate must shard even when no cache plan exists (2026-12-08). The
# per-file cache plan leaves `misses` empty when the gated tree cannot answer `--plan` (no `missFiles` in
# tooling/cache/cache.ts, or a cache env this host lacks), and the previous full branch then handed shard-unit.sh a
# `$G/selected.files` it never wrote: every FULL-refused gate refused in 45 s as "shard plan failed" (l-mute-quarantine
# 03:53, l-main-quarantine-styles and l-main-lander-tmpdir 05:54-06:04). Runs the real `unit_tests` against a fake
# checkout and a stub shard, with `planned` answering nothing. Pass a path to check an older lander: against the
# pre-fix script the first case fails exactly as the fleet did.
set -u
LG=${1:-$(cd "$(dirname "$0")/.." && pwd)/land-git.sh}
SETUPDIR=$(cd "$(dirname "$0")/.." && pwd)
REAL_NODE=$(command -v node)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export W=$T/work G=$T/gates
git init -q --bare "$T/origin.git"
git init -q -b main "$W" && cd "$W" || exit 1
echo base >a.txt && git add -A && git commit -qm base && git remote add origin "$T/origin.git" && git push -q origin main
mkdir -p tooling/land-queue tooling/land-shard tooling/land-line packages test tooling/cache
# The tree names the plan feature the deployed lander asks for, so `planned` runs its cache call rather than returning
# its arguments; the cache itself is the stub below and answers nothing (no --plan, no cache-plan.json).
printf 'export const missFiles = true\n' >tooling/cache/cache.ts
for f in tooling/land-queue/gates-main.ts tooling/land-shard/rerun-alone.sh tooling/land-line/set-budgets.sh tooling/land-queue/gates.ts; do echo '#' >"$f"; done
git add -A && git commit -qm gates && git push -q origin main
bash "$SETUPDIR/setup-lander.sh" --config "$T/conf/lander.conf" --clone "$W" --wt "$T/x/wt" --main-wt "$T/x/main" \
  --gates "$G" --gate-logs "$T/x/logs" --test-map "$T/x/map" --known-reds "$T/x/known-reds.txt" --flakes "$T/x/flakes.txt" \
  --gates-file "$T/x/gates.jsonl" --shard-hosts "$T/x/hosts.tsv" >/dev/null
export LANDER_CONFIG=$T/conf/lander.conf
mkdir -p "$G" "$T/x" "$T/bin" && : >"$T/x/known-reds.txt"
cat >"$T/bin/node" <<EOF
#!/usr/bin/env bash
# A selector that cannot narrow the stack: the full branch. Everything else is the real node (the list mapping, the
# reason parse).
for a in "\$@"; do case "\$a" in tooling/test-select/main.ts) printf '%s\n' '{"_tag":"Full","reason":"toolchain tooling/quarantine/quarantine.json","paths":["tooling/quarantine/quarantine.json"]}'; exit 0 ;; esac; done
case "\$*" in *'s.reason'*) printf '%s\n' 'toolchain tooling/quarantine/quarantine.json'; exit 0 ;; esac
exec "$REAL_NODE" "\$@"
EOF
cat >"$T/bin/pnpm" <<EOF
#!/usr/bin/env bash
# \`install\` and the list call only. LIST_FAIL=1 answers the list with an error, the case where even the fallback list
# cannot be taken and the shard has to list the project itself.
case "\$1 \$2" in
  "install --frozen-lockfile") exit 0 ;;
  "exec vitest")
    [ "\${LIST_FAIL:-0}" = 1 ] && { echo "list failed" >&2; exit 1; }
    for a in "\$@"; do case "\$a" in --json=*) json=\${a#--json=} ;; esac; done
    printf '[{"file":"%s/packages/a.test.ts"},{"file":"%s/test/b.test.ts"}]\\n' "$W" "$W" >"\${json:?}" ;;
esac
EOF
# The stub shard: real shard-unit.sh dies at its plan when SHARD_FILES names a file that is not there (rc 75, the
# fleet's "shard plan failed"); a readable list is the answer the fixed lander must hand it.
cat >"$W/tooling/land-shard/shard-unit.sh" <<EOF
#!/usr/bin/env bash
out=\$2; mkdir -p "\$out"
printf '%s\n' "\${SHARD_FILES-<unset>}" >"$T/shard-arg"
if [ -n "\${SHARD_FILES:-}" ]; then
  if [ -r "\$SHARD_FILES" ]; then cp "\$SHARD_FILES" "$T/shard-list"; else printf 'shard plan failed\n' >"\$out/shards.note"; exit 75; fi
else : >"$T/shard-list"; fi
printf 'unit ran %s file(s)\n' "\$(grep -c . "$T/shard-list")" >"\$out/tests.log"
printf 'stub 2w %sf i0s 1s\n' "\$(grep -c . "$T/shard-list")" >"\$out/shards.note"
EOF
chmod +x "$T/bin/"* "$W/tooling/land-shard/shard-unit.sh"
run_gate() { # run_gate → GATERV, GATENOTE
  PATH="$T/bin:$PATH" LAND_SOURCE_ONLY=1 LAND_W=$W LAND_G=$G bash -c '
    . "$1"
    MEMBERS=(one); TESTS=""; REGEN=0; BUDGETS=0; BTOUCH=0; NO_SHARD=0; MAX_WORKERS=2
    planned() { :; }  # no cache plan: empty misses, no cache-plan.json
    unit_tests; echo "RC=$?" >"'"$T"'/rc"
    cat "$G/select.note" >"'"$T"'/note"' _ "$LG" >"$T/out" 2>&1
  GATERV=$(sed -n 's/^RC=//p' "$T/rc" | tail -1); GATENOTE=$(cat "$T/note" 2>/dev/null)
  GATEHOST=$(cat "$G/tests.host" 2>/dev/null)
}
# No cache plan, the whole project's list taken here: the shard gets a readable list of that whole project.
rm -rf "$G"/* "$T/shard-arg" "$T/shard-list"; run_gate
check "a full gate with no cache plan passes, not refused" '[ "$GATERV" = 0 ]'
check "the gate does not call it a host failure" '[ -z "$GATEHOST" ]'
check "selected.files is written and handed to the shard" '[ "$(cat "$T/shard-arg")" = "$G/selected.files" ] && [ -s "$T/shard-list" ]'
check "the fallback list is the whole project, made relative to the tree" '[ "$(sort "$T/shard-list" | tr "\n" " ")" = "packages/a.test.ts test/b.test.ts " ]'
check "the note still names the refused selection" 'echo "$GATENOTE" | grep -q "FULL sharded: selection refused (toolchain tooling/quarantine/quarantine.json)"'
# No cache plan and no file list either: an empty SHARD_FILES makes the shard list the project itself, never a path it
# cannot read (an empty plan would pass a gate that ran nothing).
rm -rf "$G"/* "$T/shard-arg" "$T/shard-list"; LIST_FAIL=1 run_gate
check "a failed list still shards, with SHARD_FILES empty rather than missing" '[ "$GATERV" = 0 ] && [ -z "$(cat "$T/shard-arg")" ]'
check "the note says the shard lists the project itself" 'echo "$GATENOTE" | grep -q "the shard lists the project itself"'
[ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- out"; cat "$T/out"; echo "--- note"; cat "$G/select.note"; }
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
