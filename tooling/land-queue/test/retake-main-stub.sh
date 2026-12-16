#!/usr/bin/env bash
# retake-main-stub.sh: after a push, main retakes the capture groups captures:check calls stale and pushes them as one
# follow-up commit, so a line never retakes or refuses for a capture (capture-conflict-stub.sh drops its stamps). Runs the
# real retake-main.sh on a scratch origin, with node and pnpm answering captures:check and the retake commands.
set -u
HERE=$(cd "$(dirname "$0")/.." && pwd)
RM=$HERE/retake-main.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
export HOME=$T GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
S=apps/web/artifacts/capture-stamps
git init -q --bare "$T/origin.git"
git init -q -b main "$T/dev" && cd "$T/dev" || exit 1
git remote add origin "$T/origin.git"
mkdir -p "$S" apps/web/artifacts/generated tooling/land-line verification/features
printf 'node_modules\n' >.gitignore
cp "$HERE/../land-line/classify.ts" tooling/land-line/classify.ts
printf 'old' >apps/web/artifacts/generated/panel-demo-desktop.webp
echo old-hash >"$S/panel.demo.txt"
echo '{}' >verification/features/generated.json
git add -A && git commit -qm base && git push -q origin main
git clone -q "$T/origin.git" "$T/wt"
ln -s "$(cd "$HERE/../.." && pwd)/node_modules" "$T/wt/node_modules"
# The fake toolchain: captures:check reads $T/stale (one group per line); a panel retake writes the picture, its stamp and
# a non-capture file, and fails for the groups listed in $T/broken.
mkdir -p "$T/bin"
REAL_NODE=$(command -v node)
cat >"$T/bin/node" <<EOF
#!/usr/bin/env bash
case "\$*" in
  *tooling/land-line/classify.ts*)
    exec "$REAL_NODE" "\$@" ;;
  "--run captures:check")
    if [ -s "$T/stale" ]; then while read -r g; do echo "✗ \$g: 1 capture(s), UI changed since"; done <"$T/stale"; exit 1; fi
    echo "✓ every committed capture matches its UI"; exit 0 ;;
  "--run proofs:generate -- --group "*)
    g=\${@: -1}; grep -qx "\$g" "$T/broken" 2>/dev/null && exit 1
    echo "\$g" >>"$T/retook"; p=\${g#panel:}
    printf 'new' >"apps/web/artifacts/generated/panel-\$p-desktop.webp"; echo new-hash >"$S/panel.\$p.txt"
    echo '{"touched":true}' >verification/features/generated.json ;;
esac
EOF
printf '#!/usr/bin/env bash\nexit 0\n' >"$T/bin/pnpm"
chmod +x "$T/bin/"*
run() { PATH="$T/bin:$PATH" RETAKE_MAIN_WORKTREE=$T/wt RETAKE_MAIN_STATE=$T/state bash "$RM" 2>&1; }
log() { git --git-dir="$T/origin.git" log --format=%s main; }
echo panel:demo >"$T/stale"
out=$(run)
check "a stale group is retaken and pushed as one commit on main" '[ "$(log | head -1)" = "test(web): retake panel:demo on main" ] && [ "$(log | wc -l | tr -d " ")" = 2 ]'
check "the pushed commit holds the picture and its stamp only" '[ "$(git --git-dir="$T/origin.git" show --name-only --format= main | sort | tr "\n" " ")" = "apps/web/artifacts/capture-stamps/panel.demo.txt apps/web/artifacts/generated/panel-demo-desktop.webp " ]'
check "a non-capture file the retake wrote is named, not pushed" 'echo "$out" | grep -q "not pushing files outside the captures: verification/features/generated.json"'
check "the commit says Changelog: none" 'git --git-dir="$T/origin.git" log -1 --format=%B main | grep -qx "Changelog: none"'
: >"$T/retook"
out=$(run)
check "no new push: nothing runs again" '[ ! -s "$T/retook" ] && [ "$(log | wc -l | tr -d " ")" = 2 ]'
# A line lands; its group is fresh: nothing is committed.
cd "$T/dev" && git pull -q origin main && echo x >README.md && git add -A && git commit -qm "feat: a line" && git push -q origin main
: >"$T/stale"
out=$(run)
check "fresh captures after a push: no commit" '[ "$(log | head -1)" = "feat: a line" ]'
# A group whose retake fails is named and skipped for the backoff, so it does not cost every push.
echo y >>README.md && git add -A && git commit -qm "feat: another line" && git push -q origin main
echo panel:broken >"$T/stale"; echo panel:broken >"$T/broken"
out=$(run)
check "a failed retake is named and nothing is pushed" 'echo "$out" | grep -q "could not retake panel:broken" && [ "$(log | head -1)" = "feat: another line" ]'
echo z >>README.md && git add -A && git commit -qm "feat: a third line" && git push -q origin main
out=$(run)
check "the failed group is skipped on the next push" 'echo "$out" | grep -q "panel:broken failed at .*, skipped"'
check "a run already in progress is not doubled" 'mkdir "$T/state/.lock" && [ -z "$(run)" ] && [ -e "$T/state/.pending" ]; rmdir "$T/state/.lock"'
echo "--- $pass ok, $fail failed"
[ "$fail" = 0 ]
