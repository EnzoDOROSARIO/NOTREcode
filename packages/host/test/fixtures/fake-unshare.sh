#!/bin/sh
# Linux's `unshare` on a host that restricts unprivileged user namespaces: the binary is there, the wrapper cannot run,
# and every child it starts dies at once. Copied into a temp directory under the name `unshare` by
# test/network-sandbox-userns.test.ts, which counts the calls in `unshare-probe.log` beside it.
printf 'probe\n' >> "$(dirname "$0")/unshare-probe.log"
printf 'unshare: write failed /proc/self/uid_map: Operation not permitted\n' >&2
exit 1
