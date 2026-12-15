# config-set: what a settings write boots

The numbers behind `notre config set` (golden rule 10, [plans/03 § performance
budgets](../../../plans/03-harness.md#performance-budgets)). A one-shot write boots the settings registry and nothing
else: its command row declares the boot set, so it no longer composes every built-in and no longer rebuilds the whole
generation after the write. Before, a changed value booted all 74 built-ins and then built a second generation in the
same process, discarded when the CLI exited.

Since [boot-audit.md](boot-audit.md) (2026-12-12) no row declares its set: every write derives it from its plan, and
`config set` boots the 5 entries `config.set`'s plan names instead of the 3 its row listed.

## Method

Build the bundle the way `notre-update` does, on the branch being measured:

    node apps/cli/build.ts --no-binaries

Copy `apps/cli/dist` (before) and the new `dist` (after) to the measuring host and run both against one scratch
`NOTRECODE_HOME`, a warm Node compile cache per build id, and a scratch `notre serve --port 0` on the same home for the
"with a server" rows. Every timed call makes a real change (`agent-runtimes.claudeSessions false` just before it), so the
write path, its history row and the live apply are all exercised. Alternating A/B order, 10 pairs:

    for i in $(seq 1 10); do
      node before/notre.mjs config set agent-runtimes.claudeSessions false; time node before/notre.mjs config set agent-runtimes.claudeSessions true
      node after/notre.mjs  config set agent-runtimes.claudeSessions false; time node after/notre.mjs  config set agent-runtimes.claudeSessions true
    done

`NOTRECODE_BOOT_TRACE=1` splits the boot from the command. `notre --version` (a bare argv answer) and `notre config get`
(a narrowed query boot) are the reference rows.

## Provenance

a 12-thread CI host (Ryzen, 12 cores, Linux 6.18), Node v24.21.0, commit `28b277e0`, `--no-binaries` bundle, a scratch
home and a scratch `notre serve --port 0`. The host also ran fleet CI: load average 12–17 during the runs, so read the
pairs as variance and compare the boot-trace rows rather than single samples.

## 2026-12-12, with a scratch `notre serve --port 0`

| Row                                              |   Before |    After |
| ------------------------------------------------ | -------: | -------: |
| `config set` (10-pair median)                    | 2 249 ms | 1 503 ms |
| boot trace total                                 | 2 613 ms | 1 281 ms |
| plugin resolution                                |   684 ms |    44 ms |
| plugin setups (first generation)                 |   216 ms |    28 ms |
| registry build (first generation)                |    56 ms |     5 ms |
| plugin setups + registry (apply after the write) |   118 ms |    10 ms |
| pre-runtime (Node + compile cache)               |   322 ms |   227 ms |

## 2026-12-12, no server running

| Row                               |   Before |    After |
| --------------------------------- | -------: | -------: |
| boot trace total                  | 1 710 ms | 1 005 ms |
| plugin resolution                 |   451 ms |    43 ms |
| plugin setups (first generation)  |   117 ms |    29 ms |
| registry build (first generation) |    37 ms |     5 ms |

After the change a write costs what a narrowed query costs (`notre config get` read 0.9–1.5 s on the same loaded host), and
the running `notre serve` still re-reads and applies the file from its own watcher: the one-shot process no longer builds
a generation it cannot use.
