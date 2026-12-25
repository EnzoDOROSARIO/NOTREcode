#!/bin/sh
# Run from the repository root. The host supplies Node 24, strace, gcc and bubblewrap.
set -eu
P=poc/land-reads
case "$1" in
 linux) set -- linux.sh "$P/linux.sh" "$P/test";;
 native) set -- native.sh "$P/native.sh" "$P/native.c";;
 *) exit 2;;
esac
script=$1
shift
COPYFILE_DISABLE=1 tar --no-xattrs -cf - "$P/probe.c" "$@" |
ssh "${WORKER:?set WORKER to the approved Linux host}" "SCRIPT=$script; "'set -e
temp=$(ls /sys/class/hwmon/hwmon*/temp1_input | head -1)
test "$(cat "$temp")" -lt 80000
bwrap --unshare-all --clearenv --ro-bind /usr /usr --ro-bind /nix/store /nix/store \
 --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib /lib64 \
 --dev /dev --proc /proc --tmpfs /tmp --tmpfs /work --ro-bind "$(realpath "$temp")" /temp \
 --chdir /work --setenv PATH "$(dirname /nix/store/*-nodejs-24.22.3/bin/node):$(dirname /nix/store/*/bin/strace):/usr/bin" \
 /bin/sh -ec "tar xf -; sh poc/land-reads/$SCRIPT"'
