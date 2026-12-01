# Dogfood: can maocode drive the overnight executor fleet? (2026-12-01)

Question: can maocode's own primitives replace the bash fleet in the lead's working directory (`dispatch-batch.sh`,
`launch-pending.sh`, `run-vibe.sh`/`run-codex.sh`, `auto-import.sh`, `import-branches.sh`, `land-remote.sh` →
`land-git.sh`, `auto-fix.sh`, `sweep-remote.sh`/`gc-remote.sh`, `evacuate-host.sh`, `relay-cachyos.sh`)?

**Answer: not yet: one landed order went end to end, but only after the agent turn moved back to the coordinator.**
The landing half works today. A trigger on a finished Vibe run enqueues the thread. The integration queue stacks it,
gates it with project checks and lands it in 26 s, with the same result as the landed bash run (source and snapshots
byte-identical). The executor half fails on a real worker for two reasons. A remote agent turn is killed after
2 minutes, and its edits are lost. A cold sync of this repository (130 MB) silently kills the worker. The fleet cannot
switch over until those two are fixed. The orders are in
`thread-410c9f/.tmp/plans/next-twenty-f5.md` (F1–F21), ordered so each bash script can be retired one at a time.

## Setup

1. Coordinator: cachyos, scratch `MAOCODE_HOME` under `~/fleet/tmp`, CLI from a worktree at `main@origin` `bb98a8fd0`.
   It runs `mao serve --host 127.0.0.1 --port 0` with `fleet.enabled`, `fleet.listen {host: 192.168.1.78, port: 0}`
   and the plugins `integration-queue`, `project-checks`, `agent-runtimes` and `pools` turned on.
2. Worker: emi (WSL), the same CLI version, `mao worker join ws://192.168.1.78:<port> --id emi --slots 2 --tools node,vibe,git,pnpm --labels vibe`.
3. Project: a jj-colocated clone of maocode at `ab378fbbc`, the parent of `74e6f20e9`, where gq56 started landing.
4. Order: q20 brief 56 (`gq56-24-health-hint-width`), already landed as `74e6f20e9`…`1bca1d684`. A five-line header
   replaced the brief's git steps: the run has no git.
5. Model: Vibe with `deepseek-v4-1-flash-1017` (the fleet's Vibe key). No Opus or Codex tokens were spent.

## Capability table

✓ means it ran here and did the job. ◐ means it ran but only partly did the job, or it was read in code and tests but
not run here. ✗ means there is no equivalent. Gap numbers (G*n*) refer to [Gaps](#gaps).

| Bash script / capability | maocode equivalent | Status | Evidence |
| --- | --- | --- | --- |
| `dispatch-batch.sh`: plan → briefs + pending queue | none. `backlog.create/split` and `plans.*` hold items, but nothing turns `## <L>n.` plan sections into orders. `tooling/fleet-lead` leaves this out on purpose (plans/work/fleet-lead.v2026-11-29.md) | ✗ | The trial brief was adapted by hand (G11) |
| `launch-pending.sh`: pending queue, per-host caps, disk guard, runner per host | `fleet.run` and remote turns pick the least-loaded worker; `slots` is advertised but not enforced as a cap; `HostPressure` is Darwin-only and not wired in; `tooling/fleet-lead place` is library code | ✗ | `plugins/fleet/src/coordinator.ts:695-708`; nothing queues an order for later (G11) |
| `run-vibe.sh` / `run-codex.sh` on a Linux host | an account per host (`mao accounts add --kind vibe --host emi --profile-dir /home/emi/.vibe`), `ai-accounts.remoteTurns`, then `mao chat <thread> --agent vibe`. agent-runtimes streams the CLI on the worker through `fleet.exec`, and the edits come back into the thread workspace | ◐ | It ran on emi (`ranOn` emi) and was **killed at 2m04s**, with 0 files back (G1). The same turn with the account on the coordinator completed in about 6.5 min (45 tool calls) |
| worktree off `origin/main`, `pnpm install`, trust folder | content-addressed snapshot of the thread workspace: no `.git` and no `node_modules`, and Vibe sees an untrusted directory | ◐ | The agent had to run `pnpm install` itself and could not commit; Vibe warned that AGENTS.md was ignored (G6) |
| tmux keeper, session survives the ssh scope | `mao worker join` is a plain process (started here with `setsid nohup`); `compute.provision --provider ssh` starts one over ssh (not tried) | ◐ | The worker exits when its coordinator connection ends and does not reconnect (G3) |
| `vibe-cleanup.sh`: reap what a session left | a worker deletes its run directory and kills the process group when a `fleet.exec` ends | ◐ | Covered by `plugins/fleet/test/exec.test.ts`; not observed here |
| `auto-import.sh` loop | the trigger `run` source (`kind: agent.external.vibe`, `states: [completed]`) → `Invoke integrations.enqueue {thread: "{{event.data.threadId}}"}`, or `cron`/`poll` sources for periodic steps | ◐ | The trigger fired on the finished run (`trg_bcf92b7a`). Creating it over the transport was refused (G9) |
| `import-branches.sh`: origin branches → land queue | not needed in the thread model: the work stays in the coordinator's thread workspace. Nothing imports git branches | ◐ | `integrations.enqueue` takes a thread, not a branch |
| `relay-cachyos.sh`: read-only deploy key | `fleet.exec` brings edits back to the coordinator, so a worker never needs push rights | ◐ | Designed for (`Applied` frame) but not reached: the remote turn timed out first (G1) |
| `land-remote.sh` → `land-git.sh`: rebase a batch of 6, gates, bisect, push | `integration-queue` (`batchSize: 6`, stack → `checks.run` once → `stackLand`, prefix bisection on red) | ◐ | **Landed in 26 s**, checks 5/5. It lands on the local `main` bookmark only: it never fetches origin and never pushes (G8). The landed commit has no description (G7) |
| land-git gates | `project-checks.checks`: `install`, `typecheck`, `fmt`, `features`, `tests` (the order's three test files plus three always-run files) | ◐ | Receipt `b3810fa2`: install 1.6 s, typecheck 3.0 s, fmt 0.6 s, features 0.6 s, tests 19.4 s (36/36). `lint`, `regen` and `map` were not declared in the trial. There is no generated-file conflict auto-resolve and no rerun of a test that only timed out |
| tests on a worker | `mao tests run <files> --remote` | ✗ | Each file runs as `node <file>` in a snapshot with no dependencies: `ERR_MODULE_NOT_FOUND` (G5) |
| `auto-fix.sh`: failed verdict → fix session | a parked entry posts to its thread and the inbox; the trigger `Wake` action exists | ◐ | Not exercised (nothing parked). No event exists for a trigger to match a park (G12) |
| `sweep-remote.sh` / `sweep-orphans.sh` | `leftovers.list/remove`, this machine only | ✗ | `mao leftovers` → `✓ nothing left over` on the coordinator; nothing looks at workers (G13) |
| `gc-remote.sh` | the worker deletes run directories and bounds its blob cache at start | ◐ | No periodic gc and no worktree or test-cache gc on workers (G13) |
| `evacuate-host.sh` | `fleet.drain` (internal, not exposed); the move controls are planned exposures | ✗ | No rescue to a branch or patch and no requeue (G13) |
| enrollment | `mao fleet enroll` → `mao worker join` | ✓ | Joined over the LAN in about 4 s. Pitfalls: a 60 s token TTL, and a wrong flag named in the hint (G10a) |
| keep host awake | the worker keeps the machine awake while it works (`--no-keep-awake` turns that off); `mao keep-awake` | ✓ | `nothing holds it: no run, fleet command or test run is in flight here` |

## End-to-end transcript (cachyos clock, trimmed)

```text
12:09 mao config set fleet.enabled true; mao plugins enable integration-queue project-checks agent-runtimes pools
      mao serve --host 192.168.1.78 --port 0
        Error: server.tokens is empty and 192.168.1.78 is neither loopback nor a tailnet address, so nobody could connect   (G10f)
      mao config set fleet.listen '{"host":"192.168.1.78","port":0}'; mao serve --host 127.0.0.1 --port 0   → http://127.0.0.1:44731
      mao fleet enroll
        error: could not reach the installation's server at http://127.0.0.1:7340 … or pass --remote-url …          (G10a: the flag is --url)
      mao fleet enroll --url http://127.0.0.1:44731   → mao worker join ws://192.168.1.78:38977 --token …   (60 s)
emi:  mao worker join ws://192.168.1.78:38977 --id emi --slots 2 …   → joined ws://192.168.1.78:38977 as emi
      mao fleet workers   → emi  2  16  node,vibe,git,pnpm  linux  0 blobs
      mao ops run fleet.run '{"command":"hostname; …","workerId":"emi"}'   → exited 0 on emi in 13 ms
      mao accounts add --kind vibe --id vibe-emi --host emi --profile-dir /home/emi/.vibe
      mao chat new "<brief>" --agent vibe --workspace --remote-url …
        error: --workspace creates the workspace on the machine that runs the turn                                   (G10e)
      mao threads new "gq56 health hint width"; mao workspaces create <thread>; mao chat <thread> "<brief>" --agent vibe --yes
        run c4f30515 failed — emi: lease expired after 11987 ms of silence; the worker process is gone, nothing cached (G2, G3)
      fleet.run with the thread workspace (7,588 files, 130 MB): lease expired after 11985 ms (reproduced)
      fleet.leaseTtlMs 300000 → Transport error after 304 s, the worker gone again; ss shows 2 fleet listeners       (G2, G4)
      cold 6 MB 3.3 s · cold 28 MB 6.8 s · cold 78 MB 20.5 s · full workspace with a warm cache 6.9 s
      mao config set approvals.mode full-access --thread <thread>   (an ask-mode Vibe refuses every tool)
12:24 mao chat <thread> "<brief>" --agent vibe --yes   (account on emi)
        WARN this CLI reports its session and usage in a file, which a fleet worker cannot return; this turn keeps neither
        run c5d4c0aa: running 2m04s → failed: the external agent exited with a signal (stderr: Warning: …/wcache/runs/e0ecf51bd6d3df77
        is not trusted; project configuration (.agents/, AGENTS.md) will be ignored …) — Check that vibe is authenticated …
        jj diff --stat → 0 files changed                                                                               (G1, G6)
      mao tests run apps/tui/test/screen-health.test.ts --remote
        PlacementFailed: … no connected worker advertises node   (the worker was alive on the previous generation)       (G4)
      after rejoining: Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@effect/platform-node' …                       (G5)
12:27 mao accounts add --kind vibe --id vibe-cachy --profile-dir ~/.vibe   (host local, so the turn runs on the coordinator)
      mao chat <thread> "<brief>" --agent vibe --yes
12:34   run 0061ee32: completed (45 tool calls); jj diff: health.ts, two snapshots, new test, new artifact
      mao triggers create --input '{… "source":{"type":"run","config":{"kind":"agent.external.vibe","states":["completed"]}} …}' --remote-url …
        error: triggers.create was refused by transport: triggers.create is not exposed by this server                  (G9)
      (created in-process instead; the first fire failed on my own input key `threadId` → `thread`, and the error named it)
      mao triggers fire trg_bcf92b7a …   → integrations.enqueue → a7854458 running
12:36   a7854458 landed: checks b3810fa2 5/5 (install, typecheck, fmt, features, tests 36/36), main → bfbbdf918 (no description) (G7)
      mao ops run integrations.watch '{}' --remote-url …
        error: integrations.watch: UnknownOperation — … is a subscription; use streamEncoded … (mao plugins enable integrations) (G10d)
```

Comparison with the bash landing (`74e6f20e9`…`1bca1d684`): `apps/tui/src/app/screens/health.ts` and both
`screen-health-*.txt` snapshots are byte-identical to `1bca1d684`. The test file has 127 lines against 129, and the
`h3-health-hint.txt` artifact has 34 against 25. The executor's SHOWCASE recorded red-then-green (`expected 'short problem — ' to equal 'short problem'`).
The executor also wrote `~/notes-gq56-24-health-hint-width.md` on the coordinator, following the brief; it was deleted
during cleanup.

## Gaps

Ranked by how much each blocks switching over. Each one is an order in `next-twenty-f5.md`.

1. **G1, blocker: a remote agent turn dies at 2 minutes and loses its work.** `runRemoteExternalProcess` sends
   `fleet.exec` without a `timeoutMs` (`plugins/agent-runtimes/src/remote-process.ts:173-179`). Fleet then defaults to
   `commandTimeoutMs ?? 120_000` (`plugins/fleet/src/plugin.ts:188,460`), and no config key reaches that option
   (`packages/runtime/src/profiles.ts:166`, `config.ts:117-119`). The hint after the kill blames sign-in or the model.
   → F1.
2. **G2, blocker: a cold sync of a real workspace kills the worker.** Blobs travel inline in one frame, so the worker
   stops heartbeating, its lease expires after 12 s, and the worker exits. At 78 MB the sync works; at 130 MB it fails.
   → F4.
3. **G3: the worker exits silently** when its coordinator connection ends: no reconnect, no log line. → F2.
4. **G4: each config change leaks a fleet listener** (three ports open on one serve pid) and leaves the workers attached
   to the dead generation. Every `mao config set` therefore disconnects the fleet. → F3.
5. **G6: a snapshot run has no dependencies, no VCS and no trust.** The executor must install dependencies itself and
   cannot commit. Vibe ignores AGENTS.md in the untrusted run directory. A remote Vibe turn keeps no session or usage.
   → F5.
6. **G7: the queue lands an undescribed revision on `main`.** → F7.
7. **G8: the queue never fetches or pushes**, so `origin/main` never moves. land-git rebases onto a fresh
   `origin/main` and pushes, retrying when the push races. → F8.
8. **G9: the owner's own CLI cannot reach triggers, integrations or checks over the transport.** Each `server.expose`
   edit is a config change, which brings back G4. → F6.
9. **G5: `tests.run` cannot gate this repository.** It runs `node <file>` in a snapshot with no dependencies. → F10.
10. **G12: auto-fix has no event to listen to.** A parked entry reaches the thread and the inbox but no trigger
    source. → F9.
11. **G11: there is no order queue** with per-host caps and disk or memory admission, and nothing parses a plan
    into orders. → F16–F18. Plan parsing stays a planner convention (fleet-lead decision) until the owner decides otherwise.
12. **G10: CLI dead ends.** A hint names `--remote-url` where the flag is `--url`, and the command silently falls back to
    `:7340`, the port of the live server on the fleet hosts. `mao compute providers` has no remote flags. There is no
    `mao fleet run`. `ops run` on a subscription gives a wrong did-you-mean. `chat --workspace --remote` refuses.
    A LAN bind has no token path. → F11–F15 (a–e); the LAN-bind token path (f) has no order yet.
13. **G13: no remote hygiene.** Leftovers, gc and drain/evacuate do not reach workers. → F19–F21.

## Switch-over order

Each step retires one bash script once its orders land, with the bash fallback kept until a night runs clean:

1. F1–F5 (executor on a worker) → retire `run-vibe.sh`, `vibe-cleanup.sh` and `relay-cachyos.sh`; for one night, run
   one Linux host through `mao chat --agent vibe` with an account on each worker.
2. F6–F8 (landing) → retire `import-branches.sh`, `land-remote.sh` and `land-git.sh`: a `run` trigger enqueues each
   finished thread, and the queue lands it and pushes `origin/main`.
3. F9 → retire `auto-fix.sh`: a trigger on `integration.parked` wakes the thread's own agent with the failing check.
4. F10, F16–F18 → retire `launch-pending.sh` and the tests half of the gates; `dispatch-batch.sh` becomes "create backlog
   items from the planner's orders".
5. F11–F15, F19–F21 → retire `sweep-*.sh`, `gc-remote.sh` and `evacuate-host.sh`; the `auto-import.sh` loop becomes a set of
   triggers.

## What worked (do not regress)

1. Enrollment over the LAN via `fleet.listen.host`; `fleet.run` on a named worker in 13 ms.
2. An account per host sends the agent turn to the worker that holds the profile.
3. A local Vibe turn through agent-runtimes in a jj thread workspace reproduced the landed fix exactly.
4. The trigger `run` source plus `Invoke integrations.enqueue`: an `InvalidInput` names the missing key.
5. integration-queue with project-checks: stack, gate once, land, all in 26 s.

## Limits

1. One order, one worker, one daytime run: batching (6 at a time), bisection and a parked entry were not exercised.
2. `compute.provision --provider ssh`, `pools` and budgets were not tried.
3. Codex was not run: no Codex tokens were to be spent.
4. The gate set left out lint, regen and map to keep the trial bounded.
5. Times are single runs on named hosts, not benchmarks.
6. Cleanup: every PID started here was stopped (serve 896606 and its supervisor 903853 on cachyos; workers 119651,
   122091, 122616, 130873 and 134614 on emi). The scratch homes, the clone and both CLI worktrees were removed; the live
   `:7340` server and `~/.maocode` were not touched.
