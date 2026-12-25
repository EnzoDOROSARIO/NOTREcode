#!/bin/bash
# Runs ON the Linux host: a command inside a copy-on-write view of a checkout, without network, home or secrets.
# box.sh <checkout> <out dir> <command…>; the checkout is never written, and poc/ comes from $PWD/poc.
set -eu
checkout=$1 out=$2; shift 2
mkdir -p "$out"
temp=$(for h in /sys/class/hwmon/hwmon*; do [ "$(cat $h/name)" = k10temp ] && echo $h/temp1_input; done)
[ "$(cat $temp)" -lt 85000 ] || { echo "HOT $(cat $temp)" >&2; exit 75; }
node=$(dirname /nix/store/*-nodejs-24.22.3/bin/node) strace=$(dirname /nix/store/*/bin/strace)
exec bwrap --unshare-all --die-with-parent --clearenv --ro-bind /usr /usr --ro-bind /nix/store /nix/store \
 --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib /lib64 --ro-bind /etc/passwd /etc/passwd \
 --dev /dev --proc /proc --tmpfs /tmp --size 2000000 --tmpfs /small --dir /tmp/home \
 --overlay-src "$checkout" --tmp-overlay /repo --tmpfs /repo/.tmp --tmpfs /repo/.notrecode \
 --overlay-src "$PWD/poc" --tmp-overlay /repo/poc/land-reads --bind "$out" /out --ro-bind "$temp" /tmp/temp \
 --chdir /repo --setenv PATH "$node:$strace:/usr/bin" --setenv HOME /tmp/home --setenv CI 1 "$@"
