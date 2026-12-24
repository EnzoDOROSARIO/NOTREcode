#!/usr/bin/env bash
# ends-with-stub.sh <folder> [<pid>]: ends every process that names a stub's folder, then removes the folder. The queue, runs and
# jobs under test have sessions of their own, so nothing else ends them: queues that were left started 140 programs a second on m1.
# With the pid of the stub that calls it, it first waits until that stub is gone: a stub that is killed runs no EXIT trap.
dir=${1:?} stub=${2:-}
if [ -n "$stub" ]; then
  exec perl -MPOSIX -e 'my $stub = shift; POSIX::setsid(); sleep 1 while getppid == $stub; exec @ARGV' "$stub" bash "$0" "$dir" </dev/null >/dev/null 2>&1
fi
for _ in $(seq 1 50); do pkill -KILL -f "$dir/" || break; sleep 0.1; done
rm -rf "$dir"
