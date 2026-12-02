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

## Round 2 (same day, after F1–F21)

**Answer: yes, with workarounds: maocode drove the same order end to end, on the worker, through the queue, into a
scratch remote.** The Vibe turn ran on emi (4m28s, 42 tool calls), and its edits came back to the coordinator's thread
workspace. A `run` trigger enqueued the thread. The queue gated it with 7 checks, landed it and pushed the scratch
remote's `main` in 80 s. The source and both snapshots are byte-identical to the bash landing. Getting there took three
hand-fixes that a night run cannot make, so the bash executor stays for now. (1) `agent-runtimes.auth` defaults to
`oidc`, which drops the API key the fleet's Vibe login uses (G15). (2) A coordinator restart, or a quick worker restart,
leaves the worker stopped until someone re-enrolls it by hand (G16, G17). (3) Two runs of the same snapshot share one
run directory on the worker: a `tests run` reverted the live turn's edits halfway through, and the agent noticed and
reapplied them (G14). Orders F22–F33 are in `thread-410c9f/.tmp/plans/next-twenty-f7.md`.

### Setup (round 2)

1. Both hosts: a CLI worktree at `main@origin` `029a1adad`, `pnpm install --offline --frozen-lockfile`, and a wrapper
   with `MAOCODE_HOME=~/fleet/tmp/df2/home`. The live `:7340` server (cachyos pid 148619) and `~/.maocode` were not
   touched.
2. Project: a jj-colocated clone at `ab378fbbc`, the parent of the gq56 landing. Its `origin` is a bare scratch repo
   `~/fleet/tmp/df2/remote.git`, not GitHub.
3. Coordinator config: `fleet.enabled`, `fleet.listen {192.168.1.78, port 0, later 40659}`, the plugins `integration-queue`,
   `project-checks` and `agent-runtimes`, `integration-queue.remote {name: origin}` and `batchSize 6`,
   `agent-runtimes.remoteSetup ["pnpm","install","--offline","--frozen-lockfile"]` and `auth cli`,
   `ai-accounts.remoteTurns true`, and `approvals.mode full-access`. `fleet.testCommand` was written by hand into
   `config.json` (G18).
4. Gates (`project-checks.checks`): install, typecheck, **lint**, fmt, **regen**, features, and tests (the order's three
   files). Lint and regen were left out in round 1. Baseline on the clone: typecheck 14 s, lint 27 s, fmt 1 s, regen 23 s,
   features 0 s, all green.
5. Order: q20 brief 56, behind a four-line header: there is no git, leave the edits in place, and write no notes file.
   Model: Vibe `deepseek-v4-1-flash-1017` with an account on emi (`--host emi`). No Opus or Codex tokens were spent.

### Steps

| # | Step | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Enroll without `--url` (F11) | ✓ | `mao fleet enroll` found the serve this home recorded and printed `mao worker join ws://192.168.1.78:40659 --token …` |
| 2 | Worker joins over the LAN | ✓ | `joined … as emi`; `mao fleet workers` → `emi 2 16 node,vibe,git,pnpm linux 912.0 GB` (free disk shown, F17) |
| 3 | `mao fleet run` (F13) | ✓ | `--worker emi -- "hostname; uname -r"` → `emi-fixe`, `exit 0 on emi in 7 ms` |
| 4 | Cold sync of the 130 MB workspace (G2 → F4) | ✓ | `--workspace proj` → `7588` files, `130M`, worker still joined with 7,550 blobs cached; the warm rerun's command took 56 ms (cold wall time not captured) |
| 5 | A config change keeps the listener and the worker (G4 → F3) | ✓ | `config set integration-queue.batchSize 6` → the same pid holds :40659, emi still listed, `fleet run` 10 ms |
| 6 | Pin `fleet.listen` to the port it already holds | ✗ | `WARN … plugin fleet failed to set up … EADDRINUSE 192.168.1.78:40659 … The previous plugins keep serving` (G24) |
| 7 | `mao config set fleet.testCommand …` (F10) | ✗ | `error: no setting is named fleet.testCommand`; `config search fleet` lists only enabled/heartbeatMs/leaseTtlMs/listen (G18) |
| 8 | `mao plugins enable a b c` | ◐ | `Unexpected positional arguments`; three calls work |
| 9 | Account on the worker | ◐ | Without `--remote`: `fleet.run on worker emi failed (ResolutionError)`, hint `Load the fleet plugin…` (G19). With `--remote-url`: `vibe-emi vibe emi on` |
| 10 | Coordinator restart: worker reconnect (F2) | ◐ | `fleet worker emi: lost the coordinator …; reconnecting`, then `enrollment denied: enrollment token unknown or expired`; the hint names `mao fleet enroll --worker-id emi`, a flag that does not exist (G16) |
| 11 | Restart a worker under the same id | ✗ | `enrollment denied: worker id emi is already connected`; the new worker exits, and the next turn fails `lease expired after 19618 ms of silence` (G17) |
| 12 | `mao chat new --workspace --remote` (F15) | ✓ | Thread `b0c7a194` and its workspace were created on the server |
| 13 | `remoteSetup` before the turn (F5) | ✓ | `pnpm install` on emi: `Packages: +499 … Done in 1.6s`; Vibe argv carries `--trust` |
| 14 | Vibe auth on the worker | ✗→✓ | `Missing MISTRAL_API_KEY environment variable for mistral provider`: the builtin default `auth: oidc` sets `VIBE_CLI_OIDC_ENABLED` and drops the key. The hint blames sign-in, and the README says the default is `cli` (G15). After `config set agent-runtimes.auth cli` it ran |
| 15 | Remote turn on emi (G1 → F1) | ✓ | 20:00:24 → 20:04:52, `run d77c11af: completed`, 42 tool calls. The agent reported red then green, typecheck, lint, fmt, regen and features green |
| 16 | `mao tests run --remote` with `fleet.testCommand` (F10) | ✓ | `remote (forced): 1 file(s) on emi`, vitest `2 passed`, 2.8 s. **But** it ran in the agent's own run directory `runs/e0ecf51bd6d3df77`, and its materialize reverted `health.ts` and both snapshots at 20:01:25. The agent: "Something outside the tests reverted `health.ts` … I reapplied" (G14) |
| 17 | Edits come back to the thread workspace | ✓ | `jj diff --stat`: health.ts, two snapshots, the new test, the new artifact (5 files, +65 −7) |
| 18 | Session and usage of the remote turn | ✗ | `WARN this CLI reports its session and usage in a file, which a fleet worker cannot return; this turn keeps neither` (G22, round 1 G6 remainder) |
| 19 | Trigger created over the transport (F6) | ✓ | `mao triggers create --remote` → `trg_98091163` (`run`, `agent.external.vibe`, `completed` → `integrations.enqueue {thread}`), fired once |
| 20 | Gate and land (batch of up to 6) | ✓ | `d70d5965 landed` in 80 s. Receipt `0d1ba3fc` 7/7: install 11.7 s, typecheck 7.8 s, lint 28.0 s, fmt 0.5 s, regen 23.5 s, features 0.6 s, tests 6.9 s (12/12) |
| 21 | Push to the scratch remote (G8 → F8) | ✓ | `git --git-dir remote.git log main` → `7c8c87a8` on top of `ab378fbb`; `origin` on GitHub untouched |
| 22 | Landed description (G7 → F7) | ◐ | Not empty any more. It is the thread title, which `chat new` took from the brief's first line: `# Run header (replaces the git steps below)`. One squashed commit instead of the order's three (G23) |
| 23 | Result against the bash landing `1bca1d684` | ✓ | `health.ts`, `screen-health-80x24.txt`, `screen-health-120x40.txt` sha1 identical. The test has 29 lines against 129, and the artifact 68 against 25 |
| 24 | Parked landing (no tokens): a misformatted file | ✓ | `68179f25 refused`, checks lint and fmt; posted to the thread and the inbox (`✗ failed Integration 68179f25…`); the remote `main` did not move |
| 25 | The refusal note names the failure | ✗ | Note and `firstLine`: `lint, fmt failed alone: oxlint: 0 errors, 556 warnings within caps…`. The real line is `over cap: apps/tui files 1 > 0 / parked-probe.ts:1 unused file` (G21) |
| 26 | `integration.parked` reaches automations (G12 → F9) | ✓ | Re-enqueued `fcba51e8` → event trigger `trg_7ae456b4` fired with `data.threadId`, `check: lint`, `failedChecks [lint, fmt]`. Its action failed on my template path (`{{event.data.threadId}}` must be `{{event.data.data.threadId}}`) |
| 27 | The owner reads events over the transport | ✗ | `events.recent is not exposed by this server` (G20) |
| 28 | Drain (F19) | ✓ | `mao fleet drain emi --confirm` → `drained emi: 0 still running`; the worker printed `drained …, so it stays down` and exited. Its message names the missing `--worker-id` flag again (G16) |
| 29 | Worker cleanup | ◐ | `runs/` was empty after each run and after the drain (F20/F21). The blob cache, 126 MB in `/tmp/maocode-worker-emi`, outside the scratch home, outlived the worker. No command clears it (G26) |
| 30 | Coordinator cleanup | ◐ | `mao leftovers --remote` → `✓ nothing left over`. After `kill <serve>`, its `mao supervisor home` child (1385648) kept running until I killed it |
| 31 | Human output | ◐ | `mao tests run` and `mao accounts add` print raw JSON without `--json`. `mao fleet drain` still has `--url` next to `--remote-url` (G25) |

### Gaps (round 2)

Ranked by how much each blocks the switch-over. Each one is an order in `next-twenty-f7.md`.

1. **G14, blocker: concurrent runs of one snapshot share its worker run directory.** A second run re-materializes the
   directory over a live agent turn. A night with tests and turns on one worker would corrupt the turns. → F22.
2. **G15, blocker for API-key logins:** the builtin `agent-runtimes.auth` defaults to `oidc`, unlike the README. The hint
   for `Missing MISTRAL_API_KEY` never says `mao config set agent-runtimes.auth cli`. → F23.
3. **G16/G17: workers do not survive a coordinator restart or a quick worker restart.** Rejoin tokens live in memory,
   the hint names a flag that does not exist, and a rejoin is refused while the old socket is still held. → F24–F26.
4. **G18: three fleet settings cannot be set from the CLI** (`commandTimeoutMs`, `testCommand`, `minFreeDiskMb`). → F27.
5. **G19: `accounts add --host <worker>` fails in-process with a wrong hint.** → F28.
6. **G22: a remote turn keeps no session or usage.** Resume and budgets do not work for worker turns. → F29.
7. **G23: an order cannot name its landed description** (no `--title` on `chat new`). → F30.
8. **G21: the refusal note quotes a summary line, not the failure.** An auto-fix turn would start from the wrong line.
   → F31.
9. **G20: the owner cannot read events over the transport.** → F32.
10. **G24, G25, G26: listen pinning, human output, worker cache location.** → F33–F35.

### Switch-over order (round 2)

1. F22, F23 → run one Linux host's Vibe orders through `mao chat --agent vibe --remote` for one night, with tests kept
   off that worker. Retire `run-vibe.sh`, `vibe-cleanup.sh` and `relay-cachyos.sh` once it runs clean.
2. F24–F28 → the fleet survives restarts and is configured from the CLI alone. Retire `evacuate-host.sh`: drain already
   works.
3. F29–F31 → a run trigger plus the queue replaces `import-branches.sh`, `land-remote.sh` and `land-git.sh`. Remote
   push works today. A parked trigger with `Wake` replaces `auto-fix.sh`.
4. F32–F35 → retire `sweep-*.sh` and `gc-remote.sh`. `launch-pending.sh` waits on a test of F16–F18 under load. Plan
   parsing (`dispatch-batch.sh`) stays a planner convention.

### Limits (round 2)

1. One order, one worker. Batching of six, bisection, the slot cap under load (F16), a disk-floor refusal (F17) and
   `backlog.start` holds (F18) were not exercised.
2. Single runs on named hosts, not benchmarks. The cold-sync wall time was not captured.
3. Cleanup: cachyos serve 1380798 and 1382170 and supervisor 1385648 were killed. On emi, workers 1098913 and 1123381
   exited on denial, 1112481 was killed, and 1128544 exited on the drain. Removed: both CLI worktrees (`git worktree
   remove`), `~/fleet/tmp/df2` on both hosts (scratch homes, clone, bare remote, thread workspaces) and
   `/tmp/maocode-worker-emi`. No `~/notes-*` file was written. Afterwards, `pgrep` found no process of the run on either
   host.

## Round 3 (same night, a persistent home the owner can watch)

**Answer: yes: one order ran on a worker, the queue gated and landed it, the scratch remote's `main` moved, and the
owner can watch the thread live in the web UI.** One machine is both coordinator and worker (emi is out), the home is
persistent (`~/fleet/mao-live-home`), and `mao serve` lives in a tmux session bound to the tailnet address, so nothing
here needs my shell after it starts. The Vibe turn ran on the local worker (32 tool calls, 7m23s) and its five files
came back to the thread workspace. A run trigger enqueued the thread; the queue gated it with 7 checks and landed and
pushed it in 2m16s. `health.ts` and both snapshots are byte-identical to the bash landing `1bca1d684`. Two gaps remain:
the owner's own CLI cannot do the setup over the transport without a `server.expose` edit per command (G27), and the
automatic run→enqueue handoff is unproven because the first trigger's template path was wrong (G28).

### How to open it

1. **URL**: <http://100.117.188.61:7351> (the tailnet address of `cachyos-x8664-alex`; the server is the tmux session
   `mao-live` on that host).
2. **Login**, in a terminal on cachyos:
   `~/fleet/bin/mao-live web login --remote-url http://100.117.188.61:7351`
   It prints a one-use link that expires in 10 minutes. Run it in a terminal: a pipe gets the address and the command
   instead of the link (that is the product's rule, not a bug).
3. **What the owner sees**: the thread list with project `mao-live-proj` and thread `gq56 health hint width`. Opening
   the thread shows the live timeline: the model chip `deepseek-v4-1-flash-1017`, one row per tool call, `Running` and
   `2 watching` while the turn runs, then the final answer with the red-then-green and the checks it ran. `⌘K` →
   `Landing queue` opens the queue panel, where entry `8737c177` reads `landed`; `mao integrations list` says the same
   over the CLI.

### Setup (round 3)

1. cachyos only, coordinator AND worker. CLI worktree `~/fleet/mao-live` at `main@origin` `efe249222`
   (`git worktree add --detach`), `pnpm install --offline --frozen-lockfile` (13.1 s), web built with
   `node apps/web/src/build.ts` (the page needs `apps/web/dist`).
2. Home `~/fleet/mao-live-home`, persistent. `~/fleet/bin/mao-live` is the wrapper (`MAOCODE_HOME` + `node
   ~/fleet/mao-live/apps/cli/src/main.ts`). `~/.maocode` and the live `:7340` server were not touched.
3. Config: `fleet.enabled`, `fleet.listen {host: 100.117.188.61, port: 7352}`, `server.host/port` =
   `100.117.188.61:7351`, `server.expose` = `@default`, `@ui` plus the setup operations G27 lists,
   `integration-queue.remote {name: origin}`, `integration-queue.checks` = install, typecheck, lint, fmt, regen,
   features, tests, `agent-runtimes.auth cli`, `agent-runtimes.remoteSetup` = `pnpm install --offline --frozen-lockfile`,
   `ai-accounts.remoteTurns`.
4. Project: `~/fleet/mao-live-proj`, a jj-colocated clone at `ab378fbbc` (the parent of the gq56 landing). Its `origin`
   is the bare scratch repo `~/fleet/mao-live-remote.git`, never GitHub.
5. tmux session `mao-live`: window 0 runs `mao serve`; window 1 runs
   `mao worker join ws://100.117.188.61:7352 --id cachy --slots 2 --tools node,vibe,git,pnpm --labels vibe`.
   `mao fleet workers` → `cachy 2 slots 12 cpus 191.5 GB free, 7550 cached blobs`.
6. Account `vibe-cachy`: the Vibe CLI profile at `~/.vibe` (model `deepseek-v4-1-flash-1017`), `--host cachy`, so the
   turn is placed on the worker. No Opus or Codex tokens were spent.
7. Order: q20 brief 56 behind the same four-line header as round 2 (no git, leave the edits, no notes file). Thread
   `6d23cd3a` and its workspace.

### Steps (round 3)

| # | Step | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Worktree at `main@origin` + deps + web build | ✓ | `~/fleet/mao-live` at `efe249222`; install `Done in 13.1s`; `apps/web/dist/index.html` 4 125 B |
| 2 | Persistent home, serve on the tailnet in tmux | ✓ | tmux `mao-live` window 0; `curl http://100.117.188.61:7351/` → `200`, 4 165 B; the pane printed the web UI URL and a one-use link |
| 3 | Local worker joins (same host, no emi) | ✓ | `mao fleet workers` → `cachy 2 12 node,vibe,git,pnpm linux x64 191.5 GB 0 blobs` |
| 4 | The owner's CLI over the transport | ✗ | `accounts.add`, `workspaces.create`, `config.set`, `integrations.enqueue/list`, `triggers.create/fire`, `web.login`, `threads.export` were each refused until added to `server.expose` (G27) |
| 5 | Vibe turn on the worker | ✓ | `run faad3d2e` 06:48:19→06:55:42Z, 32 tool calls, `ranOn cachy`; `jj diff --stat` 5 files, +145 −8 |
| 6 | Run→enqueue trigger | ◐ | `trg_6298e539` fired on completion and failed on `{{event.data.data.threadId}}` (round 2's path, wrong for this source); `{{event.data.threadId}}` on `trg_982ad363` works when fired by hand (G28) |
| 7 | Queue gates | ✓ | entry `8737c177`; receipt `315cacda` 7/7: install 14.9 s, typecheck 11.5 s, lint 43.1 s (7/7), fmt 1.4 s, regen 46.0 s, features 0.9 s, tests 12.1 s (13/13) |
| 8 | Land and push to the scratch remote | ✓ | `main` → `5c0f3f355b9a` in 2m16s (rebase 4.3 s, gates 130.4 s, push 0.9 s); `git --git-dir ~/fleet/mao-live-remote.git log main` → `5c0f3f35` on top of `ab378fbb`; the GitHub `origin` did not move |
| 9 | Result against the bash landing `1bca1d684` | ✓ | `health.ts`, `screen-health-80x24.txt`, `screen-health-120x40.txt` sha1 identical. The artifact has 67 lines against 25, the test 110 against 129 |
| 10 | Landed description | ◐ | `gq56 health hint width`: the thread title, not the order's three commits. One squashed revision |
| 11 | Watch it in the browser | ✓ | Signed in with the one-use link (through an ssh tunnel to `127.0.0.1:7351`: the preview browser loads loopback only). The list shows `mao-live-proj` and the thread; the thread shows the model chip, every tool call, `Running`/`2 watching` during the turn and the final answer after it |
| 12 | A worker turn's session and usage | ✗ | `WARN … this CLI reports its session and usage in a file, which a fleet worker cannot return; this turn keeps neither` (round 2 G22) |
| 13 | `mao triggers delete` | ✗ | `Unknown subcommand "delete" for "mao triggers"`, so the wrong trigger stays listed (G29) |
| 14 | Worker hygiene | ✓ | `workers/cachy/runs/` empty after the turn; the 126 MB blob cache lives under the home, not `/tmp` (F20/F21 held) |
| 15 | Server survives my exit | ✓ | tmux session `mao-live` still up, `curl` 200 after my ssh commands closed; serve, worker and login window are its three windows |

### Gaps (round 3)

Ranked by how much each blocks an owner watching a real run. Each one is an order in `next-twenty-f7.md` or a new one.

1. **G27: the owner's own CLI cannot set the installation up over the transport.** Seven commands of this walkthrough
   (`accounts.add`, `workspaces.create`, `config.set`, `integrations.enqueue`/`list`, `triggers.create`/`fire`,
   `web.login`, `threads.export`) were refused with "not exposed by this server" and a `server.expose` hint. Each edit
   applies live (F3 held: the listener and the worker survived it), but the list grows with every new command the walk
   needs. The web UI itself needs none of them: `@ui` covers the page.
2. **G28: a trigger's template paths are not discoverable.** The run source's event data is
   `{runId, kind, threadId, state, reason, output}`, so the action reads `{{event.data.threadId}}`; round 2's note
   recorded `{{event.data.data.threadId}}` for another source. The refusal is `InvalidInput: Expected string at
   ["thread"]`, which names the target field, not the paths that exist. Fixing it cost a second `triggers.create` and a
   manual fire, so the *automatic* run→enqueue handoff is unproven here (the queue path itself is proven).
3. **G29: no `triggers delete`.** A wrong trigger cannot be removed from the CLI; the round-3 walk leaves
   `trg_6298e539` listed next to the working `trg_982ad363`.
4. **G22 (round 2, still open): a worker turn keeps no session or usage.** Resume and budgets do not cover fleet turns;
   the web Usage view shows the turn's tokens from the provider, not the run.
5. **Minor: no `mao messages` group and `threads.export` is not exposed.** `messages.list` exists as an operation only,
   so reading a thread's messages from the CLI goes through `mao ops run` or the in-process export.

### Switch-over order (round 3)

1. G27 → a `server.expose` preset (or `@owner`) that covers the walkthrough, so an owner never edits a list to run the
   product from its own CLI.
2. G28, G29 → a template path that names what exists, and `triggers delete`/`remove`; then the run→enqueue handoff is
   one `triggers.create` with no manual fire.
3. G22 → a worker turn returns its session and usage, so resume and budgets reach fleet turns.
4. Then the round-2 order stands: F22, F23 → one Linux host's Vibe orders for a night, with tests kept off that worker.

### Limits (round 3)

1. One order, one worker on the coordinator host. Batching of six, bisection, a parked entry, the slot cap under load
   and `fleet drain` were not exercised.
2. The host was busy: another agent's `vitest run --project system` was running during the turn and the gates, so the
   7m23s turn and the 130s gate are single runs on a loaded box, not benchmarks.
3. The automatic run→enqueue handoff is unproven (G28); the enqueue that landed came from a hand-fired trigger carrying
   the run's thread.
4. Cleanup: the ssh tunnel and the preview page were closed. The tmux session `mao-live` (serve, worker, login window),
   `~/fleet/mao-live`, `~/fleet/mao-live-home`, `~/fleet/mao-live-proj` and `~/fleet/mao-live-remote.git` are left in
   place on purpose. `~/.maocode` and the live `:7340` server were not touched; no process outside tmux was started.

## Cutover step 1 (2026-12-02)

**Initial preflight (before the resumed attempt below).** The original HTTP endpoint requested for `mao-coord` was
`http://100.117.188.61:7352`. On cachyos, `ss -ltnp` showed that the existing `mao-live` process (PID 3036561) owns both `100.117.188.61:7351` (web) and
`100.117.188.61:7352` (its fleet worker listener). A fresh home does not isolate TCP ports. No bind or login was attempted
against that listener, no substitute port was chosen, and neither existing server (`:7340`, `mao-live`) was changed.
`launchctl print` showed `dev.maocode.fleetloop` running on the M4; it was not paused.

### Verified preparation

1. cachyos has a fresh JJ-colocated worktree at `~/fleet/mao-coord`, pinned to `origin/main`
   `5f37c5ec66d826e6bd31bc4b4f7a1fb1e371ba46`. `pnpm install --offline --frozen-lockfile` and
   `node apps/web/src/build.ts` passed; the generated web index was 4,125 bytes. The wrapper `~/fleet/bin/mao-coord` uses
   `~/fleet/mao-coord-home` and changes from `$HOME` to `/tmp` before starting the CLI when invoked from `$HOME`.
2. One new, unstarted native item (`b5p9`) owns only `docs/guide/fleet-coordinator-service.md`: document how to check both
   listeners before starting another coordinator. `mao ops run plans.previewOrders` returned exactly one canonical
   `m12-canary-01` packet, digest `9c302b93b781d64a5fc82494fa3000e7910374ca90d4200cd961213ccf2514fb`.
   `order-handoff … dispatch` checked the clean base and printed one draft input; it did not call `backlog.start`.
   The request, packet and draft are retained under the fresh home. Recheck `origin/main` and re-preview if the base moved.
3. Neither `pending-orders.txt` nor `land-remote.txt` received the canary. The M4's `git ls-remote` saw no
   `refs/heads/gm12-canary-01`. There is no attempt, exact candidate SHA, hand-back or canary lander verdict.

### Initial gaps

1. Resolve the `:7352` allocation without interrupting the existing installation. Once a distinct HTTP and fleet listener
   are authorized, start the dedicated tmux service and verify served owner access plus `fleet workers`. Enroll exactly
   one cachyos slot with the target-local Vibe profile and `deepseek-v4-1-flash-1017`. No worker joined, no profile was
   changed, and no Vibe, Opus or Codex turn ran in this cutover.
2. The pinned `order-handoff … legacy-receipt gm12-canary-01` refused with exit 4 before reading a candidate: its
   allowlist accepts only `gm12-4-<order>`. Reconcile the allowlist with the exact requested branch before dispatch; do not
   put a different branch in the receipt or bypass the review fence.
3. `mao --help --all` worked; `backlog start` appeared after enabling backlog only in the fresh home. On this pin
   `ops describe` still returned `not_found` for both `backlog.start` and `plans.previewOrders`, even though the generated
   backlog group and the runtime preview were available. Also, the dispatch helper emits a top-level `model` and no
   `execution`: for the single served start, replace it with exact `execution: { workerId, account, model }` as the
   backlog contract requires, rather than running the draft verbatim.
4. Served dispatch, worker placement and complete edit return, manual review, SHA-pinned relay, and legacy landing remain
   unverified. Only after the worker's reviewed result is pinned should the M4 fetch and push that exact SHA non-forced,
   verify the remote ref, and queue `gm12-canary-01`. Check `land-queue.log` and independently confirm publication.

### Resumed attempt: coordinator up, strict Vibe lease refused

1. `ss -ltnp` showed the authorized pair free. Tmux `mao-coord` now serves HTTP at <http://100.117.188.61:7361> and
   fleet WebSocket at `ws://100.117.188.61:7362`; HTTP returned 200, and owner CLI calls reached the served installation.
   Login from a cachyos terminal: `~/fleet/bin/mao-coord web login --remote-url http://100.117.188.61:7361`.
   The fresh checkout was fast-forwarded to `origin/main` `ad7dc73dba73943122f89f21b2f490501c94f2cd` and rebuilt with
   the frozen offline install. `ad7dc73db` is also the first report's `PUSHED` verdict, verified on `origin/main`.
2. Served `fleet workers` showed one `cachy-coord` slot, Vibe 3.1.5 available on cachyos, and 207,084,666,880 free bytes.
   The coordinator registered the target-local keyed Vibe profile as `vibe-cachy-coord`. No credential was copied and
   no alternate provider was selected. Native integration was disabled. The existing servers and bash LaunchAgent stayed up.
3. Re-previewed the same item `b5p9` on that base (digest `8bc9a1e40cd4ab17df0c2058a133381aa327f0c9a9b849d62769c0825293e625`).
   The revised worker proof does not assume `.git` in a snapshot. `order-handoff … dispatch` checked the clean base;
   `backlog.ready` returned `ready: true`. `ops describe` still returned `not_found` for `backlog.start` and
   `plans.previewOrders`. The helper still emitted top-level `model`, so the single served start used the packet's exact
   base and instructions and manually supplied `execution: { workerId: "cachy-coord", account: "vibe-cachy-coord", model:
   "deepseek-v4-1-flash-1017" }` instead, with no top-level `model` or host fallback.
4. `backlog.start` returned success and moved the item to `doing`, but `runs.get` showed run
   `4a871800-8ebd-4e71-8b49-de66631eccff` failed in thread `229b2d20-f055-4971-b3c2-48fb94e2839a`:
   `ExternalAgentFailure: no vibe account can take a strict vibe turn` (sign-in unknown). Direct `accounts.status` and
   `accounts.quota` both said `unknown`; the pinned adapter cannot read the plan allowance from this CLI login. This is
   not evidence the profile is signed out or out of credit. Strict bound leasing requires verified auth and fresh
   positive quota, so it stopped before worker launch. `runs.inspect` was unavailable because tracing is off;
   `runs.get` supplied the failure and null output. The workspace was clean and empty over the pinned base, the worker
   had zero outstanding jobs, cached blobs and run directories, and the item had no completed attempt receipt. No model
   turn ran; no `ranOn`, edit-return receipt, human review or checked candidate SHA exists.
5. The approved `gm12-4-canary-01` passed the unchanged receipt branch guard and reached the empty-attempt refusal.
   Neither canary branch exists on origin; no canary row or `VERDICT` was seen in the legacy queues or log. Nothing was
   relayed. Preserved the failed run, item, workspace and evidence under the isolated lane; no replay. Stopped only the
   idle pilot worker window and left the coordinator running (`HTTP 200` after cleanup).
6. Resume only once this remote Vibe lane can supply fresh positive auth and quota to strict admission. Reconcile the
   preserved failed attempt and recheck the main pin before authorizing any continuation. Do not remove the binding,
   fabricate quota evidence, or route the same item through bash.

### L5: official Vibe admission and retry

1. `gl14-5-vibe-unreported-quota`: legacy `VERDICT PUSHED` at `ba80be711`; verified against `origin/main`. L5 reads
   the official Vibe 3.1.5 `setup/status` reply on the profile host without opening a session or running a turn. A named
   profile with a CLI-confirmed sign-in and no supported quota reading now yields `unreported`; failed reads remain
   `unknown` and exhausted accounts stay held. The lease records `quota: unreported` in the run journal. Red before the
   change: 3 of 4 targeted status/admission cases failed as expected; green after: 55 focused tests, typecheck, changed
   lint, format, and regeneration. Two existing timer-sensitive cases failed when wider checks ran concurrently, then
   passed in the separate runtime suite. The broad principles audit flagged an unchanged device-login consent description.
2. Rebuilt the isolated coordinator at `ba80be7111e7cc075ba17098e914910034f10487` and respawned just the tmux `serve`
   pane. HTTP `:7361` returned 200; fleet `:7362` accepted one `cachy-coord` slot. The existing `:7340`, `:7351`, `:7352`
   listeners and the legacy LaunchAgent were not restarted. Initial status reads were inconclusive with the stock probe
   bound. A temporary diagnostic logged only method/reply shapes, and was removed. With the coordinator's
   account probe/selection bounds set to 15/16 seconds the unwrapped official CLI returned `authenticated` (profile-owned
   key) and `unreported` quota, with no remaining percentage invented.
3. Reconciliation confirmed that run `4a871800-8ebd-4e71-8b49-de66631eccff` had no dispatch record, terminal output or
   workspace edits. `backlog.reconcile` released its claim and returned the same item `b5p9` to `todo`; the failed run
   and its workspace were retained. Main had advanced, so the retry uses a separate JJ base workspace on
   `070666713503a144d8b123dc88ee0cf35eb1ff57` rather than modifying the running coordinator's serving checkout.
4. Served `plans.previewOrders` and `order-handoff … dispatch` checked packet
   `2c1a2658aee6aa2116671619eb2b46cc2c463bd963a7bcc5b5717aa202498f03` for `m12-canary-01`. The one bound retry used
   `cachy-coord`, `vibe-cachy-coord`, and `deepseek-v4-1-flash-1017`. The pilot Vibe invocation offered only
   `read_file` and `write_file`; the dedicated coordinator allowed writes for that dispatch only, then returned to
   the default `ask` mode. Review and publication stayed separate. No other order or provider ran here.
5. Run `8b08df27-865b-4420-acfa-7ebb3c381ca3` (thread `1fa3def8-b79a-4a69-a30b-f0154b870ede`) completed in 44.6 seconds,
   exit 0, five tool calls, `ranOn: cachy-coord`, `quota: unreported`. `runs.record` has one `external-intent` and a
   `quota-admission` naming the worker and account. The worker's exact file SHA-256 matched the coordinator workspace:
   `02b27e0323292c82306fbbe42f4110adf05ecb1a5251280ac7f9adb6f52290aa`. `order-handoff … review` allowed one file,
   `docs/guide/fleet-coordinator-service.md`; manual diff and whitespace review confirmed one four-line note, no deletions.
6. `legacy-receipt` accepted the reviewed, linear commit `deda63022536c5038484431be7f4a2e3811be7ee` at
   `gm12-4-canary-01`, with an empty child on the coordinator. The M4 fetched that ref over SSH, verified the parent,
   owned path and content checksum, pushed the exact tip non-forced, verified the remote ref, and only then registered
   it with the legacy lander. The canary never entered legacy dispatch.
7. The legacy log recorded `VERDICT agent-imp-gm12-4-canary-01 PUSHED (git batch of 2) deda63022`. Independently,
   `origin/main` contained the exact reviewed commit and its guide bytes matched the worker SHA-256. Step 1 is complete:
   one real Vibe turn through the persistent coordinator, exact review and M4 relay, and legacy publication.
8. Remaining gaps: the completed output still had no Vibe session ID; the worker reported `outstanding: -1` after the
   run even with zero worker run directories. The account probe needed a longer configured bound on this host. The
   operator still assembled the exact `execution` binding and did the review, relay and queue registration by hand.
   Stopped only the pilot worker window. The coordinator stayed up (`HTTP 200`); native integration stayed disabled.

## Cutover step 2

**Production publish held.** Rebuilt `~/fleet/mao-coord` at `origin/main`
`6e6b7bdbfff559d9b36b58a5c93b469f522394fd` and respawned only its existing tmux `serve` pane. The M4 could reach
<http://100.117.188.61:7361> (`HTTP 200`); `ss -ltnp` showed the same process on fleet `:7362`. The `:7340`, `:7351`,
and `:7352` listeners kept their original PIDs, and `dev.maocode.fleetloop` stayed running. Production integration
queue and remote push stayed off.

1. Wrote one native-only Vibe canary, `m12-canary-02` / `en20`, owning only `docs/guide/fleet-landing-gates.md`: document
   verification of the published receipt SHA independently on origin. Served `plans.previewOrders` and the read-only
   `order-handoff … dispatch` preflight accepted packet digest `f60bb1754393e56bba3fb78779c912308eb07acd69fd7b103a931a59ef3b8f43`
   at that base. Kept the item in `inbox`; no `backlog.start`, model turn, native enqueue, legacy dispatch row, canary
   branch, or push. Re-preview the packet on current main before any start.
2. The coordinator and pilot worker launcher still use the same OS identity (UID 1000), including both persistent homes.
   There is no separate, approved writer for this lane; the existing cachyos deploy credential is the read-only path.
   The coordinator had no SSH agent socket or Git SSH override. A second directory or `0600` key under the same UID
   would not isolate a production writer from the worker or agent tools. No credential was installed, forwarded, or
   exercised for a production write. Keep native push off until an approved repo-scoped writer runs under an identity
   inaccessible to the Vibe worker. The legacy fleet can continue its other orders.
3. The native host lock cannot fence the legacy writer on `m1-perso`. The M4 LaunchAgent can hand it another batch as
   soon as a legacy row arrives; disjoint order IDs or a momentarily empty queue do not reserve `origin/main` for the
   native writer. Added M21 (`gm12-21-shared-writer-window`) to the cutover plan for a shared publish window that holds
   legacy rows without stopping intake or consuming them. No production config, writer permissions, scripts or queue
   policy changed. The new writer identity remains a separate operator prerequisite.
4. On cachyos, ran the unchanged eight-gate manifest commands on a disposable checkout with a separate bare `origin`,
   empty homes, and no production credentials. Frozen install, typecheck, lint, formatting, regeneration, map and
   feature checks passed. The first regeneration run failed with a full `/tmp` (`SQLITE_FULL`); a private disk-backed
   `TMPDIR` made the exact check pass, without changing code or clearing shared temporary files. The unfiltered tests
   gate was red: the sealed home lacked Playwright's pinned Chromium, among other failures. No narrower suite or
   timeout-only rerun can turn that into a passing production gate.
5. The same test run passed the focused bare-origin fixtures for six-entry gates and red-member isolation, trusted
   repair and genuine conflict, source pin, moved remote base, host lock and restart recovery. Those fixture receipts
   do not qualify a real queued gate run. Still unverified: one- then six-entry landing with real green gates in the
   served path, the isolated production writer window, and a published canary SHA. Resume only after those prerequisites
   are met and M21 can be proved with legacy intake live.

### Writer follow-up: separate UID, shared privilege

1. The owner approved and provisioned `mao-writer` (UID 1001, home mode `0700`) and confirmed a repository-scoped deploy
   key could read origin under that identity. The worker launcher still runs as UID 1000 (`astahmer`), which has
   `(ALL) NOPASSWD: ALL`. From that context, a non-interactive `id -u` invoked as `mao-writer` returned `1001`.
   No key was opened, printed or transferred. The mode bits separate direct access, but not access through sudo. A
   narrow wrapper cannot constrain an existing unrestricted sudo grant; do not activate it from this worker context.
2. The native queue currently selects a remote and fetch/push flags. Its `workspaces.stackLand` implementation runs
   `jj git push` under the runtime UID; no configured publish-only identity or command exists. Added M22
   (`gm12-22-isolated-publisher`) for the exact checked-commit publisher, and M23 (`gm12-23-fleet-writer-setup`) for
   convergent setup of the writer and unprivileged worker/agent identities with an effective isolation check. The
   operator's administrative login need not change. An approved one-entry docs canary can use a fast-forward-only push
   while legacy intake runs: if main moves, re-stack and gate once. Reconcile an unknown push outcome against origin
   first. This exception is not a replacement for M21's multi-entry rollout fence.
3. Stopped before dispatching `m12-canary-02`: `en20` was still in `inbox` with zero attempts, both legacy queues lacked
   the canary, and origin had no canary ref. No writer wrapper, queue/config update or push was attempted. The coordinator
   still returned HTTP 200 and the M4 LaunchAgent stayed active. The real eight-gate profile and published canary SHA are
   still unverified.
