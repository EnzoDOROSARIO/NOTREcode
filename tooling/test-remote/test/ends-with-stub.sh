#!/usr/bin/env bash
# ends-with-stub.sh <folder> [<pid>]: ends every process that names a stub's folder or works in it, then removes the folder. The
# queue, runs and jobs under test have sessions of their own, so nothing else ends them: queues that were left started 140 programs
# a second on m1. The tests of a run are `node node_modules/vitest/…`, and a subshell of the stub has the stub's own words: only the
# folder they work in tells whose they are.
# With the pid of the stub that calls it, it first waits until that stub is gone: a stub that is killed runs no EXIT trap.
dir=${1:?} stub=${2:-}
# Never a folder above this script: that is a checkout, or the root.
case "$(cd "$(dirname "$0")" && pwd -P)/" in "${dir%/}"/*) echo "ends-with-stub.sh: $dir holds this script, nothing ended" >&2; exit 2;; esac
if [ -n "$stub" ]; then
  exec perl -MPOSIX -e 'my $stub = shift; POSIX::setsid(); sleep 1 while getppid == $stub; exec @ARGV' "$stub" bash "$0" "$dir" </dev/null >/dev/null 2>&1
fi
cd / || exit 1
# Exit code 0 while it found one. The stub that calls this from its EXIT trap works there too, and stays.
end_workers() {
  perl -e 'my ($dir, $caller) = @ARGV; my (%at, $pid);
    if (-d "/proc/self") { for (glob "/proc/[0-9]*") { my $cwd = readlink "$_/cwd"; $at{substr $_, 6} = $cwd if defined $cwd } }
    else { for (`lsof -a -u $< -d cwd -Fpn 2>/dev/null`) { if (/^p(\d+)/) { $pid = $1 } elsif (/^n(.*)/) { $at{$pid} = $1 } } }
    my @left = grep { $_ != $caller && index("$at{$_}/", "$dir/") == 0 } keys %at;
    kill "KILL", @left; exit(@left ? 0 : 1)' "$dir" "$PPID"
}
for _ in $(seq 1 50); do
  found=; pkill -KILL -f "$dir/" && found=1; end_workers && found=1
  [ -n "$found" ] || break
  sleep 0.1
done
rm -rf "$dir"
