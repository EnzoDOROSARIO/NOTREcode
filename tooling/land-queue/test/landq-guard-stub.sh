#!/usr/bin/env bash
# landq-guard-stub.sh: the guarded requeue (landq-guard.sh, land-10x R2) against a fake ledger and a real bare repo.
# Infra refusals requeue up to their cap and canary the host; a main-red refusal is excused only on an exact fingerprint
# from another branch in another batch, never for a line that changes the named file, is held until main moves, expires,
# and never requeues the same entry twice on one base.
set -u
GUARD=$(cd "$(dirname "$0")/.." && pwd)/landq-guard.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
git init -q --bare "$T/origin.git"
git init -q -b main "$T/w" && (cd "$T/w" && echo a >a && git add a && git commit -qm a && git remote add origin "$T/origin.git" && git push -q origin main)
Q=$T/q; L=$Q/ledger.tsv; REPO=$T/repo.git; FLEET=$T
mkdir -p "$Q"; : >"$L"
git init -q --bare "$REPO" && git --git-dir="$REPO" remote add origin "$T/origin.git"
NOW_AT=""
now() { if [ -n "$NOW_AT" ]; then echo "$NOW_AT"; else date '+%F %T'; fi; }
event() { printf '%s\t%s\t%s\t%s\t%s\n' "$1" "$(now)" "$2" "$3" "${4:-}" >>"$L"; }
latest() { awk -F'\t' '{last[$1]=$0} END{for (s in last) print last[s]}' "$L" | sort -n; }
state_of() { latest | awk -F'\t' -v s="$1" '$1==s{print $4}'; }
detail_of() { latest | awk -F'\t' -v s="$1" '$1==s{print $5}'; }
LANDQ_MAIN_FETCH_EVERY=0
# shellcheck source=../landq-guard.sh
. "$GUARD"
declare -A FILES=()
guard_line_files() { [ "${FILES[$1]+set}" ] || return 1; printf '%s\n' "${FILES[$1]}"; }
PROBE_RC=1
probe_lander() { return "$PROBE_RC"; }
ago() { date -r $(( $(date +%s) - $1 )) '+%F %T' 2>/dev/null || date -d "@$(( $(date +%s) - $1 ))" '+%F %T'; }
main1=$(git --git-dir="$T/origin.git" rev-parse main); main1=${main1:0:12}

# Infra: requeued twice with a key on main's sha, the host canaried, the third refusal stands.
event 1 l-a running "batch of 2 on m1 (lane 1) mode=selected"
guard_infra 1 l-a "no verdict from the lander" m1
check "infra: first no-verdict is requeued, not refused" '[ "$(state_of 1)" = queued ]'
check "infra: the requeue carries key=<branch>@<main sha>" 'case $(detail_of 1) in *"key=l-a@$main1") true ;; *) false ;; esac'
check "infra: the host is a canary" '[ -f "$Q/canary/m1" ]'
check "canary: a host whose forced probe fails stays out" '! guard_canary_ok m1'
PROBE_RC=0
check "canary: a forced probe that passes readmits it" 'guard_canary_ok m1 && [ ! -f "$Q/canary/m1" ]'
check "canary: a host never canaried is admitted without a probe" 'PROBE_RC=1 guard_canary_ok cachyos'
guard_infra 1 l-a "READY from the lander with no push"
guard_infra 1 l-a "no verdict from the lander"
check "infra: the third infra refusal stands (cap 2)" '[ "$(state_of 1)" = refused ] && [ "$(guard_count 1 infra-requeue)" = 2 ]'
check "LANDQ_GUARD=0 records the refusal as before" '(GUARD_ON=0; guard_infra 9 l-off "no verdict from the lander"; [ "$(state_of 9)" = refused ])'

# Main red: an exact fingerprint from another branch in another batch.
lint="NOT_PUSHED agent-imp-l-b gate=lint first={\"task\":\"lint\",\"key\":\"a1c7ac8355e5\",\"ok\":false,\"millis\":34028,\"detail\":\"tooling/plans-check/main.ts:34 prefer-effect-array-helpers over cap\"} gate 0m53s (install 1)"
lint2=$(printf '%s' "$lint" | sed 's/a1c7ac8355e5/0123456789ab/; s/34028/20711/; s/0m53s/0m41s/; s/l-b/l-c/')
check "fingerprint: timings and cache keys are stripped" '[ "$(guard_fingerprint "$lint")" = "$(guard_fingerprint "$lint2")" ]'
check "fingerprint: the named path is found" '[ "$(guard_fp_path "$(guard_fingerprint "$lint")")" = tooling/plans-check/main.ts ]'
check "fingerprint: a conflict has none" '[ -z "$(guard_fingerprint "CONFLICTS apps/cli/src/commands/serve.ts")" ]'
check "fingerprint: the other red steps are not part of it" '[ "$(guard_fingerprint "X gate=lint first=e1 | also red fmt: x")" = "lint|e1" ]'
NOW_AT=$(ago 1200); event 2 l-b running "batch of 1 on m1 (lane 1)"
NOW_AT=$(ago 1100); event 2 l-b refused "$lint"
NOW_AT=$(ago 300); event 3 l-c running "batch of 1 on m1 (lane 1)"
NOW_AT=""
FILES[l-b]="plugins/x/a.ts"; FILES[l-c]="apps/y/b.ts"
check "excuse: same first line from another branch and batch is excused" 'guard_excuse 3 l-c "$lint2"'
check "excuse: the entry is queued and held on the main sha" '[ "$(state_of 3)" = queued ] && case $(detail_of 3) in excused:*"@$main1") true ;; *) false ;; esac'
check "excuse: the first refusal of the pair is revived too" '[ "$(state_of 2)" = queued ] && case $(detail_of 2) in excused:*) true ;; *) false ;; esac'
check "held: both stay out of the batch while main has not moved" '[ -z "$(latest | guard_held_filter "$main1" | awk -F"\t" "\$4==\"queued\"")" ]'
check "held: an unknown main holds them too" '[ -z "$(latest | guard_held_filter "" | awk -F"\t" "\$4==\"queued\"")" ]'
event 3 l-c running "batch of 1 on m1 (lane 1)"
check "key: the same entry is never excused twice on one base" '! guard_excuse 3 l-c "$lint2"'
event 3 l-c refused "$lint2"
(cd "$T/w" && echo b >b && git add b && git commit -qm b && git push -q origin main)
main2=$(git --git-dir="$T/origin.git" rev-parse main); main2=${main2:0:12}
check "held: a moved main releases them" '[ "$(latest | guard_held_filter "$main2" | awk -F"\t" "\$4==\"queued\"{print \$1}")" = 2 ]'
check "key: on the new base the entry may be excused again" 'event 3 l-c running x; guard_excuse 3 l-c "$lint2" && case $(detail_of 3) in *"@$main2") true ;; *) false ;; esac'
event 3 l-c running y
check "cap: a third excuse is refused (cap 2)" '(cd "$T/w" && echo c >c && git add c && git commit -qm c && git push -q origin main); ! guard_excuse 3 l-c "$lint2"'

# Guards that keep a refusal standing.
event 4 l-d running "batch of 1"
FILES[l-d]="tooling/plans-check/main.ts"
check "touch: a line that changes the named file is not excused" '! guard_excuse 4 l-d "$lint2"'
event 5 l-e running "batch of 1"
check "unknown files: the excuse fails closed" '! guard_excuse 5 l-e "$lint2"'
FILES[l-f]="x"; event 6 l-f running "batch of 1"
check "no evidence: a first line nobody else saw stands" '! guard_excuse 6 l-f "NOT_PUSHED agent-imp-l-f gate=lint first=error rule(x) apps/z/q.ts:1 new"'
check "conflicts are never excused" '! guard_excuse 6 l-f "CONFLICTS tooling/plans-check/main.ts"'
# Same batch: two lines of one batch refused with the same line prove nothing about main.
NOW_AT=$(ago 60); event 7 l-g running "batch of 2"; event 8 l-h running "batch of 2"
NOW_AT=$(ago 30); event 7 l-g refused "NOT_PUSHED agent-imp-l-g gate=fmt first=Checking formatting... apps/q/w.ts"
NOW_AT=""; FILES[l-h]="x"; FILES[l-g]="y"
check "same batch: a batch-mate's refusal is no evidence" '! guard_excuse 8 l-h "NOT_PUSHED agent-imp-l-h gate=fmt first=Checking formatting... apps/q/w.ts"'
# TTL: evidence older than LANDQ_EXCUSE_TTL is no evidence.
NOW_AT=$(ago 9000); event 10 l-i running "batch of 1"; event 10 l-i refused "NOT_PUSHED agent-imp-l-i gate=map first=map stale: apps/old/r.ts"
NOW_AT=""; FILES[l-j]="x"; FILES[l-i]="y"; event 11 l-j running "batch of 1"
check "ttl: a refusal older than the TTL is no evidence" '! guard_excuse 11 l-j "NOT_PUSHED agent-imp-l-j gate=map first=map stale: apps/old/r.ts"'
# Revive guard: the owner already requeued the first branch.
NOW_AT=$(ago 600); event 12 l-k running "b"; event 12 l-k refused "NOT_PUSHED agent-imp-l-k gate=typecheck first=apps/t/u.ts(1,1): error TS1"
event 13 l-k queued "by=land-line"
NOW_AT=""; FILES[l-k]="x"; FILES[l-l]="y"; event 14 l-l running "b"
check "revive: a branch with a newer entry is not revived" 'guard_excuse 14 l-l "NOT_PUSHED agent-imp-l-l gate=typecheck first=apps/t/u.ts(1,1): error TS1" && [ "$(state_of 12)" = refused ]'

# Expiry: an entry held past the TTL on an unmoved main is refused with its fingerprint.
m=$(guard_main_sha)
NOW_AT=$(ago 8000); event 20 l-x queued "excused: main red? lint first line also refused l-y (19, t); held until main moves off $m key=l-x@$m"
NOW_AT=$(ago 100); event 21 l-z queued "excused: main red? lint first line also refused l-y (19, t); held until main moves off $m key=l-z@$m"
NOW_AT=""
guard_expire
check "expire: held past the TTL is refused, naming the red" '[ "$(state_of 20)" = refused ] && case $(detail_of 20) in *"main did not move"*) true ;; *) false ;; esac'
check "expire: a fresh hold stays queued" '[ "$(state_of 21)" = queued ]'

echo "landq-guard-stub: $pass ok, $fail failed"
[ "$fail" = 0 ]
