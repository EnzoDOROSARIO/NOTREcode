# @maocode/compute-microvm — provider `microvm`

MicroVMs on a machine you own, for [@maocode/compute](../compute/README.md): the default way to get workers
(boat.dev-style, but self-hosted). Renting cloud VMs is the opt-in alternative ([compute-hetzner](../compute-hetzner)).

A host is this machine (`transport: "local"`) or one reached over ssh through the shared ssh layer
(`@maocode/compute/ssh`, the one compute-ssh uses: absolute client path, `BatchMode=yes`, secrets on stdin only).
`create` probes the host read-only and takes the first engine it fully supports, strongest isolation first:

| Engine         | Needs on the host                                                                                                                                         | Isolation                                                                               | Token handover                                       | Fork                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------- |
| `firecracker`  | Linux, `/dev/kvm` usable, `firecracker`, `kernelImage`, `rootfsImage`, `curl`, `ip`; then `sudo -n` + `iptables`, or rootless: `unshare` + `relayCommand` | microVM (`firecracker+jailer` with sudo and `jailer`; `firecracker (rootless)` without) | MMDS: `printf` builtin → `curl --data-binary @-`     | no                    |
| `smolvm`       | `smolvm` (libkrun: Linux + KVM, or Apple Silicon), `image`                                                                                                | microVM                                                                                 | `machine exec --secret-env` from the shell's env     | yes, batch, warm pool |
| `microsandbox` | `msb` (libkrun: Linux + KVM, or Apple Silicon), `image`                                                                                                   | microVM                                                                                 | `msb exec` stdin → 0600 guest file, read and removed | yes, batch            |
| `gvisor`       | docker with the `runsc` runtime registered, `image`                                                                                                       | gVisor sandbox                                                                          | `docker run --env NAME` (value only in docker's env) | no                    |
| `docker`       | docker, `image`, and the opt-in `allowPlainDocker: true`                                                                                                  | container (shared kernel) — **WEAK ISOLATION** warning                                  | same                                                 | no                    |

The choice is on the machine: `compute.get` shows `isolation { kind, via, warning }`; a fallback below a microVM says
why in `warning`, naming what each skipped engine lacks. `mao compute microvm probe` (operation
`compute.microvm.probe`, a read-only query on every channel) shows per host: OS, KVM, the engine it would use, its
isolation and whether it can fork.

## Operations and channels

1. `compute.provision --provider microvm`, `compute.list | get | release` (`confirm: true`) — from the compute plugin:
   durable provisioning run per machine (crash resumes, failure compensates by destroying), idle-TTL release, cost at the
   host's `costMicrosPerHour` recorded through `usage.record` so budgets count it.
2. `compute.fork { machineId, count }` — copies a ready smolvm or microsandbox machine (`machine branch` /
   `msb fork`: copy-on-write memory and disk), stops the worker the copy inherited (pid file in the guest), and enrolls
   each copy as a new machine with its own one-time token, each through its own durable run. Optional in the
   contract: providers without `fork` do not advertise the capability.
   1. **Batch** (capability `fork-batch`): with `count > 1` all copies are made in one engine call first — smolvm
      `branch --name-prefix … --count N --no-wait-ready` (2 copies in 4 s measured), `msb fork --names …` — and each
      copy's own fork step then finds its machine. Batch copies cannot themselves be forked (smolvm refuses
      `--branchable` for batch children).
   2. **Warm pool** (`warmPool: N`, smolvm, off by default): after a source's fork, N pre-booted branches of it are kept
      (their inherited worker already stopped) under `<homeRoot>/pool/<source>`; the next fork takes one by atomic
      rename instead of booting a branch, then refills under a `mkdir` lock. Releasing the source deletes its pool.
3. `compute.microvm.probe { host? }` — what each host offers and what each engine still needs. Agent tool, MCP tool,
   `mao compute microvm probe`, palette action.

## Configuration

`fleet.compute.microvm` (schema `src/options.ts`):

```json
{
  "fleet": {
    "compute": {
      "enabled": true,
      "microvm": {
        "enabled": true,
        "sshPath": "/usr/bin/ssh",
        "hosts": [
          {
            "name": "pi",
            "target": "raspberrypi@raspberrypi.local",
            "kernelImage": "/var/lib/maocode/vmlinux",
            "rootfsImage": "/var/lib/maocode/rootfs.ext4",
            "image": "ghcr.io/me/mao-worker:1",
            "costMicrosPerHour": 2000
          },
          { "name": "mac", "transport": "local", "binaries": { "smolvm": "/opt/smolvm/smolvm" }, "image": "ghcr.io/me/mao-worker:1" }
        ]
      }
    }
  }
}
```

Options: `engines` (preference order), `isolation` (`auto` | `microvm` refuses to fall back | `container`),
`allowPlainDocker` (default **false**: a host with neither a microVM engine nor gVisor refuses, with a hint naming the
gVisor install and the opt-in), `firecrackerNetwork` (`auto` | `sudo` | `rootless`), `jailer` (default true, sudo mode
only), `warmPool` (default 0), `kvmDevice`, `networkPrefix` (Firecracker tap subnets, default `172.30`),
`workerCommand`, `workerHome`, `tools`; per host `binaries`, `relayCommand`, `engineArgs` (extra create arguments per
engine), `homeRoot`, `region`.

### Preparing a Firecracker host

1. Firecracker (and `jailer`) from the [release archives](https://github.com/firecracker-microvm/firecracker/releases)
   on PATH or in `binaries.firecracker`; the ssh user can open `/dev/kvm` (the `kvm` group or an ACL).
2. A guest kernel (`vmlinux`; Firecracker's CI kernels work, `CONFIG_IP_PNP` configures eth0 from the boot arguments)
   and an ext4 rootfs with `mao` (or a `mao` wrapper around Node + the bundled worker) and
   [`guest/maocode-guest-init.sh`](guest/maocode-guest-init.sh) as `/sbin/init`: as PID 1 it mounts what it needs,
   reads the enrollment from MMDS V2 (with curl, or Node's `fetch` on a busybox-only rootfs) and execs
   `mao worker join`. `verification/src/checks/microvm.ts` builds such a rootfs from busybox and Node with `mke2fs -d`
   (no root needed).
3. Network, one of:
   1. **sudo** — passwordless `sudo` for `ip`, `iptables`, `sysctl` (and `jailer`, `kill`, `rm` when jailed). Each
      machine gets a /24 (`<networkPrefix>.<slot>.0/24`) on tap `mvm<slot>` with NAT; slots are claimed with `mkdir`
      under `<homeRoot>/slots` and freed on destroy. The guest reaches the network.
   2. **rootless** — no sudo: `unshare` with unprivileged user namespaces, and `relayCommand` (the bundled
      `src/relay-main.ts`, `node relay.mjs`). Firecracker runs inside its own user + network namespace where the tap
      is made without privileges; a relay inside forwards `<networkPrefix>.0.1:<port>` to a unix socket, a relay outside
      forwards that socket to the coordinator. The guest reaches the coordinator and nothing else; the namespace and
      its tap vanish with the VM. No jailer (it needs root).

   The coordinator URL must be reachable from the host.

## Design decisions

1. **One provider, pluggable engines** (plans/09 "Self-hosted microVMs"): the user names hosts, not engines; the probe
   decides per host, so a Pi with KVM, a VPS without it and a Mac all work from the same config. The package keeps its
   `compute-microvm` name; the provider is `microvm`.
2. **Strongest isolation first, secure by default** (user ruling 2026-11-25): a shared-kernel docker container is
   used only with `allowPlainDocker: true`, like the network sandbox's opt-ins; it then carries a `WEAK ISOLATION`
   warning. Without the opt-in the host refuses, and the hint names the gVisor install and the opt-in.
3. **Read-only probe**: `uname`, `test`, `command -v`; `docker info` only when `runsc` exists, `sudo -n true` and
   `unshare -rn true` (an empty namespace, dropped at once) only when Firecracker is otherwise possible. Nothing is
   installed or changed by probing.
4. **Tokens on stdin, never argv**: every engine's start script reads the one-time token from stdin (ssh's or the local
   shell's) and hands it to the guest through a channel with no command line: MMDS, `--secret-env`, a removed 0600
   file, docker's environment. The token shape is checked (hex) before it is written into a JSON document.
5. **`--no-wait-ready` for smolvm branches**: `--wait-ready` (and every batch by default) waits for the source's main
   workload to run `smolvm-branch-ready`, which an `exec`-started worker cannot declare; it hung a real branch. The
   child accepts `exec` as soon as `branch` returns (smolvm 1.37.4). For the same reason the warm pool is plain
   branches, not `--hold` slots: `--hold` refuses `--no-wait-ready`.
6. **Fork = durable provisioning with a different create**: `compute.fork` reuses the provisioning run kind with a
   `from` input, so copies get the same crash recovery, compensation, TTL and cost accounting as any machine. A batch
   is a best-effort step before those runs, so a failed batch degrades to one branch per copy.
7. **Rootless Firecracker over sudo-less hosts**: most hosts the user owns grant no passwordless sudo (the Pi does
   not); a user namespace gives the tap without privileges, and a coordinator-only relay is a tighter guest network
   than NAT. The relay is an Effect program (`effect/socket`), bundled and copied to the host like the worker.

## Tests

1. `test/microvm.test.ts` (unit, 16): engine choice per host shape (complete KVM Linux → jailed Firecracker, no sudo →
   rootless Firecracker, Apple Silicon → smolvm/microsandbox, no KVM → gVisor, plain docker refused unless opted in,
   refusals naming every missing piece, `engines` order, `isolation` modes); probe is read-only; each engine's token
   handover never puts the token on argv; rootless scripts use no sudo; Firecracker teardown order; smolvm pool claim,
   refill and batch scripts; unconfigured provider and probe fail with hints. Mutation check: making `allowPlainDocker`
   default to true again turns the refusal test red.
2. `plugins/compute/test/microvm.system.test.ts` (fake hosts behind a fake ssh, real worker processes, 4): Firecracker
   (fake `firecracker` plays the guest) provision → `fleet.run` → release with tap/NAT/slot removed and the cost in
   `usage.report`; gVisor fallback with its warning, released by the idle reaper; smolvm + `compute.fork` of 2 through
   one batch branch; smolvm warm pool (cold fork fills a slot, the next fork takes it, releasing the source empties it).
3. `test/smolvm-real.system.test.ts` against a real smolvm (default `/tmp/boat-lab`, else skipped with a log line):
   create, token through `--secret-env`, cold fork, warm-pool fork, batch of 2, all keep the prepared state and stop
   the inherited worker, destroy all. Passed 2026-11-25 on the M4 (guest `Linux 6.18.60`, 68.5 s; 0 smolvm processes
   left).
4. `plugins/compute/test/microvm-real.system.test.ts` via `pnpm run verify:periodic --only compute/microvm-real`
   (ledger CP5): read-only probe of real hosts. 2026-11-25: Pi (Linux aarch64, KVM yes, docker, no
   firecracker/smolvm/msb/runsc) and VPS (Linux x86_64, no KVM, docker, no runsc)
   ([results](../../verification/results/2026-11-25-compute-microvm.md)). With the secure default both now refuse
   until gVisor is installed or `allowPlainDocker: true` is set.
5. `plugins/compute/test/microvm-lifecycle.system.test.ts` via `pnpm run verify:periodic --only
   compute/microvm-lifecycle` (ledger CP6): **a real Firecracker microVM**. Passed 2026-11-25 on the Raspberry Pi 4
   (no passwordless sudo, so rootless): resource gate (5197 MB available memory, 3428 MB free disk, load 0.86 on 4
   cores), Firecracker v1.18.0 + CI kernel 6.1.155 + a 308 MB busybox/Node rootfs under `~/.cache/maocode-fc-check`,
   provision → the worker inside the VM enrolled through MMDS → `fleet.run` ran in the guest → release, 5.4 s; then
   the directory was removed and 0 processes, 0 tap devices were left
   ([results](../../verification/results/2026-11-25-compute-microvm-lifecycle.md)). A bare Firecracker boot on the
   Pi takes 0.46 s.

Recorded CLI output (`MAOCODE_SCREENSHOTS=1`): [compute-microvm-session.txt](../../apps/cli/artifacts/compute-microvm-session.txt),
[compute-microvm-gvisor.txt](../../apps/cli/artifacts/compute-microvm-gvisor.txt),
[compute-microvm-fork.txt](../../apps/cli/artifacts/compute-microvm-fork.txt),
[compute-microvm-probe-real.txt](../../apps/cli/artifacts/compute-microvm-probe-real.txt) — render specs over real
in-process sessions, like the compute plugin's (plans/17 CP4).

## Open

1. The sudo (tap + NAT) and jailer paths are proven only on a fake host; the Pi has no passwordless sudo.
2. No real worker has joined from inside a libkrun microVM (smolvm runs use a stand-in worker); the guest needs an
   image with Node + the bundled worker and a route to the coordinator.
3. Firecracker forks (snapshot/restore) and smolvm checkpoints are not wired; microsandbox batch forks are proven on
   the fake host only. microsandbox's Docker Hub pulls fail on 0.8.2 (the lab used `docker save` + `msb load`).
4. A warm-pool fork is not faster end to end yet: the refill runs inside the fork step (11 s measured for claim +
   refill); moving the refill after the fork returns is the next step.
5. Images are the operator's: only the verification check builds a rootfs; there is no managed image builder.

## Progress

Built 2026-11-25 (wave 3): shared ssh layer moved to `@maocode/compute/ssh`, `Shell.containerRun` shared with
compute-docker, `Machine.isolation` / `forkedFrom`, `compute.fork` + `compute.adapter.fork` in the compute contract,
engines and fork here. Round 2: renamed from `compute-firecracker`, plain docker opt-in, `compute.adapter.forkBatch`,
smolvm warm pool, rootless Firecracker with the Effect relay, CP6 passed on the Pi.
