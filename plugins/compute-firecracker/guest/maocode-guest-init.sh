#!/bin/sh
# Starts the fleet worker inside a Firecracker microVM made by the maocode `microvm` provider. Bake it into the rootfs
# (rootfsImage) and run it at boot (a systemd unit or an inittab line), with `mao` on PATH.
#
# The host PUTs one MMDS document per boot: {"maocode":{"machineId","coordinatorUrl","slots","tools","labels","token"}}.
# MMDS V2 needs a session token first; each leaf is then read as plain text. The enrollment token goes from MMDS into
# the worker's environment only: it is never written to the guest's disk or put on a command line.
set -eu

mmds=http://169.254.169.254
# The guest's link is up (kernel `ip=` boot argument); MMDS answers on eth0 once a route to it exists.
ip route add 169.254.169.254 dev eth0 2>/dev/null || true

session=''
until session=$(curl -sf -X PUT "$mmds/latest/api/token" -H 'X-metadata-token-ttl-seconds: 300') && [ -n "$session" ]; do sleep 1; done
get() { curl -sf -H "X-metadata-token: $session" "$mmds/maocode/$1"; }

# The host writes the document right after the VM starts; wait for it.
until MAOCODE_ENROLLMENT_TOKEN=$(get token) && [ -n "$MAOCODE_ENROLLMENT_TOKEN" ]; do sleep 1; done
export MAOCODE_ENROLLMENT_TOKEN

labels=$(get labels || true)
mkdir -p /var/lib/maocode-worker
exec mao worker join "$(get coordinatorUrl)" --id "$(get machineId)" --home /var/lib/maocode-worker \
  --slots "$(get slots)" --tools "$(get tools)" ${labels:+--labels "$labels"}
