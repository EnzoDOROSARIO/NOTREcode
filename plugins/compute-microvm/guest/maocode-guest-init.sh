#!/bin/sh
# Starts the fleet worker inside a Firecracker microVM made by the maocode `microvm` provider. Bake it into the rootfs
# (rootfsImage) as /sbin/init, or run it from your own init, with `mao` (or a `mao` wrapper around Node and the bundled
# worker) on PATH. Works on a busybox-only rootfs: as PID 1 it mounts what it needs and installs busybox's applets.
#
# The host PUTs one MMDS document per boot: {"maocode":{"machineId","coordinatorUrl","slots","tools","labels","token"}}.
# The kernel configures eth0 from the `ip=` boot argument. MMDS V2 needs a session token first. The enrollment token
# goes from MMDS into the worker's environment only: it is never written to the guest's disk or put on a command line.
set -eu
PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
export PATH

if [ "$$" = 1 ]; then
  if ! command -v mount >/dev/null 2>&1 && [ -x /bin/busybox ]; then /bin/busybox --install -s /bin; fi
  mount -t proc proc /proc 2>/dev/null || true
  mount -t sysfs sysfs /sys 2>/dev/null || true
  mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
  mount -t tmpfs tmpfs /tmp 2>/dev/null || true
  ip link set lo up 2>/dev/null || true
fi

# MMDS answers on eth0 once a route to it exists.
ip route add 169.254.169.254 dev eth0 2>/dev/null || true

mmds=http://169.254.169.254
if command -v curl >/dev/null 2>&1; then
  session=''
  until session=$(curl -sf -X PUT "$mmds/latest/api/token" -H 'X-metadata-token-ttl-seconds: 300') && [ -n "$session" ]; do sleep 1; done
  get() { curl -sf -H "X-metadata-token: $session" "$mmds/maocode/$1"; }
  until MAOCODE_ENROLLMENT_TOKEN=$(get token) && [ -n "$MAOCODE_ENROLLMENT_TOKEN" ]; do sleep 1; done
  machine_id=$(get machineId)
  coordinator_url=$(get coordinatorUrl)
  slots=$(get slots)
  tools=$(get tools)
  labels=$(get labels || true)
else
  # No curl: Node's fetch reads the document once and prints shell assignments (values single-quoted).
  document=''
  until document=$(node -e '
    const base = "http://169.254.169.254"
    const quote = value => "\x27" + String(value).replaceAll("\x27", "\x27\"\x27\"\x27") + "\x27"
    const read = async () => {
      const session = await (await fetch(base + "/latest/api/token", { method: "PUT", headers: { "X-metadata-token-ttl-seconds": "300" } })).text()
      const answer = await fetch(base + "/maocode", { headers: { "X-metadata-token": session, Accept: "application/json" } })
      if (!answer.ok) throw new Error("no document yet")
      const doc = await answer.json()
      const names = { token: "MAOCODE_ENROLLMENT_TOKEN", machineId: "machine_id", coordinatorUrl: "coordinator_url", slots: "slots", tools: "tools", labels: "labels" }
      console.log(Object.entries(names).map(([key, name]) => name + "=" + quote(doc[key] ?? "")).join("\n"))
    }
    read().catch(() => { console.error("waiting for the MMDS document"); globalThis.process.exitCode = 1 })
  ') && [ -n "$document" ]; do sleep 1; done
  eval "$document"
  unset document
fi
export MAOCODE_ENROLLMENT_TOKEN

mkdir -p /tmp/maocode-worker
# shellcheck disable=SC2086 # labels is one comma-separated word or empty.
exec mao worker join "$coordinator_url" --id "$machine_id" --home /tmp/maocode-worker \
  --slots "$slots" --tools "$tools" ${labels:+--labels "$labels"}
