# @maocode/compute-firecracker — provider `microvm`

MicroVMs on a machine you own, for [@maocode/compute](../compute/README.md): the default way to get workers
(boat.dev-style, but self-hosted). Renting cloud VMs is the opt-in alternative ([compute-hetzner](../compute-hetzner)).

A host is this machine (`transport: "local"`) or one reached over ssh through the shared ssh layer
(`@maocode/compute/ssh`, the one compute-ssh uses: absolute client path, `BatchMode=yes`, secrets on stdin only).
`create` probes the host read-only and takes the first engine it fully supports, strongest isolation first:

| Engine         | Needs on the host                                                                                          | Isolation                                                 | Token handover                                       | Fork |
| -------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------- | ---- |
| `firecracker`  | Linux, `/dev/kvm` usable, `firecracker`, `kernelImage`, `rootfsImage`, `curl`, `ip`, `iptables`, `sudo -n` | microVM (`firecracker+jailer` when `jailer` is installed) | MMDS: `printf` builtin → `curl --data-binary @-`     | no   |
| `smolvm`       | `smolvm` (libkrun: Linux + KVM, or Apple Silicon), `image`                                                 | microVM                                                   | `machine exec --secret-env` from the shell's env     | yes  |
| `microsandbox` | `msb` (libkrun: Linux + KVM, or Apple Silicon), `image`                                                    | microVM                                                   | `msb exec` stdin → 0600 guest file, read and removed | yes  |
| `gvisor`       | docker with the `runsc` runtime registered, `image`                                                        | gVisor sandbox                                            | `docker run --env NAME` (value only in docker's env) | no   |
| `docker`       | docker, `image`, `allowPlainDocker` not false                                                              | container (shared kernel) — **WEAK ISOLATION** warning    | same                                                 | no   |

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
`allowPlainDocker` (default true, warned), `jailer` (default true), `kvmDevice`, `networkPrefix` (Firecracker tap
subnets, default `172.30`), `workerCommand`, `workerHome`, `tools`; per host `binaries`, `engineArgs` (extra create
arguments per engine), `homeRoot`, `region`.

### Preparing a Firecracker host

1. Firecracker (and `jailer`) from the [release archives](https://github.com/firecracker-microvm/firecracker/releases)
   on PATH or in `binaries.firecracker`; the ssh user in the `kvm` group; passwordless `sudo` for `ip`, `iptables`,
   `sysctl` (and `jailer`, `kill`, `rm` when jailed).
2. A guest kernel (`vmlinux`) and an ext4 rootfs with `mao` (or Node + the bundled worker) and
   [`guest/maocode-guest-init.sh`](guest/maocode-guest-init.sh) run at boot: it reads the enrollment from MMDS V2 and
   execs `mao worker join`.
3. Each machine gets a /24 (`<networkPrefix>.<slot>.0/24`) on tap `mvm<slot>` with NAT; slots are claimed with `mkdir`
   under `<homeRoot>/slots` and freed on destroy. The coordinator URL must be reachable from the host.

## Design decisions

1. **One provider, pluggable engines** (plans/09 "Self-hosted microVMs"): the user names hosts, not engines; the probe
   decides per host, so a Pi with KVM, a VPS without it and a Mac all work from the same config. The package keeps its
   `compute-firecracker` name; the provider is `microvm`.
2. **Strongest isolation first, weak isolation said out loud**: the plain-docker fallback is allowed by default so a
   host without KVM or gVisor still yields a worker, but the machine carries a `WEAK ISOLATION` warning with the fix,
   and `allowPlainDocker: false` or `isolation: microvm` refuses instead.
3. **Read-only probe**: `uname`, `test`, `command -v`; `docker info` only when `runsc` exists, `sudo -n true` only when
   Firecracker is otherwise possible. Nothing is installed or changed by probing.
4. **Tokens on stdin, never argv**: every engine's start script reads the one-time token from stdin (ssh's or the local
   shell's) and hands it to the guest through a channel with no command line: MMDS, `--secret-env`, a removed 0600
   file, docker's environment. The token shape is checked (hex) before it is written into a JSON document.
5. **`--no-wait-ready` for smolvm branches**: `--wait-ready` waits for a guest-declared branchpoint and hung a real
   branch; the child accepts `exec` as soon as `branch` returns (measured on smolvm 1.37.4).
6. **Fork = durable provisioning with a different create**: `compute.fork` reuses the provisioning run kind with a
   `from` input, so copies get the same crash recovery, compensation, TTL and cost accounting as any machine.

## Tests

1. `test/firecracker.test.ts` (unit): engine choice for each host shape (complete KVM Linux → jailed Firecracker,
   Apple Silicon → smolvm/microsandbox, no KVM → gVisor or warned docker, refusals with every missing piece, `engines`
   order, `isolation` modes); probe is read-only; each engine's token handover never puts the token on argv; Firecracker
   teardown order; unconfigured provider and probe fail with hints. Mutation check: dropping the `allowPlainDocker`
   guard makes the refusal test fail.
2. `plugins/compute/test/microvm.system.test.ts` (fake hosts behind a fake ssh, real worker processes): Firecracker
   (fake `firecracker` plays the guest: reads the MMDS document, execs the real worker) provision → `fleet.run` →
   release with tap/NAT/slot removed and the cost in `usage.report`; gVisor fallback with the warning, released by the
   idle reaper; smolvm + `compute.fork` into two copies, each its own worker and token, carrying the prepared state.
3. `test/smolvm-real.system.test.ts`: the smolvm scripts against a real smolvm (default `/tmp/boat-lab`, else skipped
   with a log line): create, token through `--secret-env`, fork keeps prepared state and stops the inherited worker,
   destroy. Passed 2026-11-25 on the M4 (guest `Linux 6.18.60`, 27.7 s).
4. `plugins/compute/test/microvm-real.system.test.ts` via `pnpm run verify:periodic --only compute/microvm-real`
   (ledger CP5): read-only probe of real hosts. 2026-11-25: Pi (Linux aarch64, KVM yes, docker, no
   firecracker/smolvm/msb/runsc) and VPS (Linux x86_64, no KVM, docker, no runsc) — both refuse without an `image`,
   and with one would run a plain docker container with the WEAK ISOLATION warning
   ([results](../../verification/results/2026-11-25-compute-microvm.md)).

Recorded CLI output (`MAOCODE_SCREENSHOTS=1`): [compute-microvm-session.txt](../../apps/cli/artifacts/compute-microvm-session.txt),
[compute-microvm-gvisor.txt](../../apps/cli/artifacts/compute-microvm-gvisor.txt),
[compute-microvm-fork.txt](../../apps/cli/artifacts/compute-microvm-fork.txt),
[compute-microvm-probe-real.txt](../../apps/cli/artifacts/compute-microvm-probe-real.txt) — render specs over real
in-process sessions, like the compute plugin's (plans/17 CP4).

## Open

1. **No real Firecracker VM has booted** (plans/17 CP6): no host has firecracker, a kernel and a rootfs; the jailer
   path and the guest init are unexercised. The Pi has KVM and is the natural first target, with the user's go-ahead.
2. **No real worker has joined from inside a microVM**: the real smolvm run uses a stand-in worker; a join needs an
   image with Node + the bundled worker and the coordinator reachable from the guest.
3. Firecracker forks (snapshot/restore), smolvm batch branches (`--count`), warm pools (`--hold`) and checkpoints are
   not wired. microsandbox's Docker Hub pulls fail on 0.8.2 (the lab used `docker save` + `msb load`).
4. Images are the operator's: nothing builds the rootfs or the OCI image with `mao` yet.

## Progress

Built 2026-11-25 (wave 3): shared ssh layer moved to `@maocode/compute/ssh`, `Shell.containerRun` shared with
compute-docker, `Machine.isolation` / `forkedFrom`, `compute.fork` + `compute.adapter.fork` in the compute contract,
engines and fork here.
