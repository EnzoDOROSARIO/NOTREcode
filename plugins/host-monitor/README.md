# @maocode/host-monitor

The Host panel and its operations: this machine's CPU, memory, load, disk and network with a short history, what
maocode causes on it, and every process with the maocode owner that started it (golden rule 13). Built from Activity
Monitor, btop, htop, Stats and Grafana's node dashboards: [research](../../docs/research/host-performance-2026-12-05.md).

## Operations

| Operation              | Kind     | What it does                                                                                                                                                                                 |
| ---------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host.metrics`         | query    | CPU, load against the cores, memory used (macOS: app + wired + compressed, as Activity Monitor), the home volume, network rates, the history, and maocode's usage per owner, heaviest first. |
| `host.processes`       | query    | Every process with CPU (htop's delta of CPU time over the interval), memory, CPU time and its owner; `scope: maocode`, `sort`, `query`, `limit`.                                             |
| `host.kill`            | mutation | SIGTERM to one process maocode owns, checked again against a fresh reading; never the server or the supervisor. Person-only, `confirm: true`. Not offered for a paired host.                 |
| `peers.host.metrics`   | query    | Internal: answers `host.metrics` for this machine to a peer holding a `host` grant.                                                                                                          |
| `peers.host.processes` | query    | Internal: the same for `host.processes`.                                                                                                                                                     |

`host` on the two readings names a paired installation (`mao://<its key>/host/<name>`): the call goes through
federation's `peers.call` and the peer's own sampler answers, so the fleet view reads every machine through the same
operations. This plugin adds both peer operations to `peers.operations` when federation is loaded.

## Owners

`attributeOwners` walks the process tree from what maocode is known to start: this server (`server`), the processes
supervisor (`supervisor`) and each process it records with its thread (`supervised`), fleet workers (`worker`), other
`mao` titles (`mao`), and, anywhere under them, harness CLIs (`harness`: claude, codex, opencode) and test runners
(`test`: vitest, playwright, jest). A plain child of the server is `child`. Everything else is the person's own and has no
owner. A harness CLI's thread is unknown (null) until the runtime that starts it records one.

## Sampling

No background work: a reading is taken when somebody asks and shared for `intervalMs` (default 1 s); the history (default
120 points) grows only while somebody reads. macOS reads `ps`, `sysctl`, `vm_stat`, `netstat -ibn`, `df`; Linux reads
`ps`, `/proc/stat`, `/proc/meminfo`, `/proc/loadavg`, `/proc/net/dev`, `df`. A probe that does not answer is listed in
`unavailable` with the step that would make it answer.

## Not yet

Per-core meters, temperatures, disk I/O rates and per-process network (btop, Stats) need per-platform tools; the panel
does not yet pick a paired host (the operations do); sort and filter are not in the URL.
