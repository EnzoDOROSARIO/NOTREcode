# shellcheck shell=bash
# stub-watch.sh: sourced by the stubs that run the real gates(). watch_stub <folder>: ends what the stub started once the
# stub or its test run is gone. A test starts a stub in a process group of its own and the gate gives each step another, so
# a run that is cut off reaches none of them, and it deletes the folder the gate waits on: five stubs stayed on cachyos
# that way (2026-12-23), each polling for good. The run is NOTRECODE_TEST_OWNER_PID (tooling/test-leaks/global.ts), as
# for the servers a test starts; by hand there is none, and only the stub's own end counts.
watch_stub() {
  local folder=${1:?watch_stub needs the folder} owner=${NOTRECODE_TEST_OWNER_PID:-}
  [[ $owner =~ ^[0-9]+$ ]] && [ "$owner" -gt 1 ] || owner=$$
  set -m # a group of its own: what stops the stub's group leaves the watcher to stop the steps
  ( set +m
    while kill -0 $$ 2>/dev/null && kill -0 "$owner" 2>/dev/null; do sleep 1; done
    # A gate can start a step between the listing and the kill, so it lists again until nothing is left.
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      targets=$(stub_processes "$folder"); [ -n "$targets" ] || break
      for target in $targets; do kill -KILL -- "$target" 2>/dev/null; done
      sleep 0.1
    done
    rm -rf -- "$folder" ) </dev/null >/dev/null 2>&1 &
  disown $! # a bare `wait` in a stub must not wait for it
  set +m
}
# stub_processes <folder>: kill targets, `-<group>` for each group with a process that names the folder. The stub's own
# group may hold its caller's processes (`stub | tee log`), so only the stub and what names the folder are taken there.
stub_processes() {
  ps -A -ww -o pid=,pgid=,stat=,command= | FOLDER=$1 STUB=$$ awk '
    $3 ~ /^Z/ { next }
    $1 == ENVIRON["STUB"] { own = $2; print $1 }
    index($0, ENVIRON["FOLDER"]) { pid[++n] = $1; group[n] = $2 }
    END { for (i = 1; i <= n; i++) { t = group[i] == own ? pid[i] : "-" group[i]; if (!seen[t]++) print t } }'
}
