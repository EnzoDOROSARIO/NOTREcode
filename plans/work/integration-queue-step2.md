# Integration queue, step 2: the in-repo consumer that retires `landq.sh`

Status: **DRAFT** (planner scratch for an Opus planner, 2026-12-12). Docs only. Nothing here is a decision.
Source: copied from `agent-web-ux-iq-step2/plans/work/integration-queue-step2.md` (2026-12-12 14:25), each slice extended
with its failing-first test (file, title, why it is red today) by `l6-6-iq2`.
Decision rows it would close: `plans/09-decisions.md:186` (one consumer, states per entry), `:187` (step 1 shipped,
"the shell scripts stay the writer and the consumer owns the batches until the consumer itself is a plugin (step 2)"),
`:188` (batching). Budget rule it must respect: `plans/09-decisions.md:185` (a landing takes at most 3 min; a batch
of 4 takes 3–6 min).

## Goal

One in-repo consumer drains the fleet landing queue, so `landq.sh` + `land-runner.sh` become a shim or disappear.
Same guarantees as today: one consumer, append-only states, ssh failover, lanes, budgets, fast-forward-only push,
readable status/cancel/wait on every channel, logs per line. The consumer is `plugins/integration-queue` (the queue
that already exists), not a second queue plugin — `docs/research/landing-queue-ops-2026-12-08.md:34-53`.

## Where the two halves stand

1. **Out of repo (the consumer today).** `/Users/astahmer/dev/maocode-threads/landq.sh` (931 lines): config, probe,
   drift, choose, lanes, push mutex, state mirror, ledger, `run`, `status`, `cancel`, `wait`, `landers`, `stats`.
   `lead-tools/land-runner.sh` pops `lead-tools/land-queue.txt` up to 8 lines and calls `lead-tools/land.sh` →
   `land-line.sh` per line. `lead-tools/qadd.ts` is the only enqueue (refusals + precheck). `precheck-line.ts` is the
   pre-queue gate on a shard host. `deploy-lander.ts` ships and sha256-checks `land-git.sh` on each lander.
   The lander runs `tooling/land-queue/land-git.sh` (stack, gate, bisect, leave `_lander` + `LANDED <token> <sha>`).
2. **In repo today.** `plugins/integration-queue` owns: SQLite store, per-target claim, batches (default 4), stack →
   `checks.run` once → `workspaces.stackLand`, prefix bisection, gate cache consult, parked notifications, panel + TUI
   (`README.md:3-9,:26-36,:70-132`). It lands **thread workspaces**. The fleet source is *read + write only*: the queue
   file is parsed and edited, `landing.enqueue` delegates to `qadd.sh` (`src/landing.ts:147-227`). `tooling/land/*`
   is a separate single-line lander with its own lock, gates and push, not the fleet's. `tooling/land-queue/*` is a
   versioned copy of the fleet scripts, and its `landq.sh` is a **597-line snapshot of the 931-line live one** (stale:
   no lanes, no per-lane push lock) — treat it as documentation, never as the consumer.
3. **The mismatch that decides the plan.** The plugin's unit is a *thread*, the fleet's unit is a
   `<id12> <bookmark>` line from a commit id (`lead-tools/qadd.ts:5-8`). Batch, ledger, push and bisection are shared;
   the unit adapter is not.

## What the consumer needs

Each item: today → repo has → missing. Paths are relative to the repo unless absolute.

1. **Gates as activities** (preflight, selected checks, tree guards, result cache). Today: `land-git.sh` does stage →
   derived preflight → selected checks → tree guards on the lander; `LAND_SOURCE_ONLY=1` lets `precheck-line.ts:114-142`
   source it. Repo has `checks.select`/`checks.run`/`checks.done` on the stack (`plugins/project-checks/src/contracts.ts:345-436`),
   tree guards (`plugins/project-checks/src/tree-guards.ts`), gate cache consult (`src/cache-consult.ts:251`, design 4 in
   `README.md:100-108`), all already wired as activities in `src/plugin.ts:505,:1097`. Missing: the same gate driven over
   an ssh lander, and the lander-side selection budget (`LAND_TEST_BUDGET`, `--budget 900 --max-file 90`,
   `plans/09-decisions.md:185`) as a config knob of the consumer.
2. **ssh failover between lander hosts.** Today: `landq.sh:91-104` parses `host name[,ssh=,config=,cmd=,when=]`,
   `probe_lander` (`:178`) checks reachability/config/clone/node+pnpm+git/gate scripts/`git fetch --dry-run` (or
   `--dry-run` push under `LANDQ_REQUIRE_PUSH`), caches the verdict for `PROBE_TTL` (`:113`), forgets a host that
   answered nothing (`:221`), skips `never` hosts (`:104`), picks the first that passes (`:282,:306`), and refuses to
   run a lander whose `land-git.sh` sha256 differs from main (`:237` → `lead-tools/deploy-lander.ts:213`). Repo has:
   nothing for a lander. `plugins/fleet` is worker-dial-in (`fleet.workers/hosts/run`, `README.md`), not ssh;
   `plugins/compute-ssh` is the only ssh adapter. Missing: host list config, probe + cached reason, drift check,
   selection order, failover on a host that dies mid-gate.
3. **State mirror (queue/ledger durable and readable).** Today: `landq.sh:423-470` pulls test map, known reds, flakes,
   `gates.jsonl` from the lander into `$LANDQ_DIR/state` after each batch and pushes the mirror to the failover host
   before its first batch; a missing map is healed, not fatal. The ledger is `$LANDQ_DIR/ledger.tsv`, append-only,
   one event per line `<seq> time branch state detail` (`tooling/land-queue/README.md:21-24`). Repo has: the ledger
   parsed read-only (`src/landing-fleet.ts:37,:150,:184`) and `integrations.*` state in SQLite (`src/store.ts:63,:268`).
   Missing: a writer for the ledger (and its `.qadd.lock` discipline, `src/landing.ts:36-110`), states
   `running/pushed/refused/host-failed/cancelled`, requeue cap 2 (`landq.sh:520`), and any state mirror at all.
4. **status / cancel / wait on every channel.** Today: `landq.sh:840` (`status [--json] [--all]`, consumer + lander +
   per-lane line), `:862` lanes, `:875` cancel (running = refuses, gate finishes), `:904` wait with timeout, `:885`
   landers, `:899` stats; surface listed in `tooling/land-queue/README.md:6-13`. Repo has `landing.queue` (read,
   ordered with lane/lander), `landing.history`, `landing.enqueue/reorder/drop`, each exposed on CLI/MCP/tool/palette
   (`src/contracts.ts:493-556`, `src/landing-exposures.ts:39-46`). Missing: `landing.run`, `landing.consumer` (owner,
   heartbeat, lanes), `landing.cancel`, `landing.wait`, `landing.landers`, `landing.logs`, `landing.stats`. AGENTS.md
   golden rule 3: one declaration per operation, no per-channel wiring.
5. **Budgets per batch (time/minutes).** Today: `MAX_SELECTED`/`MAX_FULL` 1500 s (`landq.sh:75-76`), `budget_of`
   (`:161`), a selected gate that starts selecting FULL is re-budgeted mid-run, and the consumer kills the lander's
   gate process group at the budget (never a pattern, `:691-696`). Repo has per-gate `timeout` in `tooling/land/gates.ts:37,267`
   and durable-run activity timeouts (`plugins/runs`). Missing: a per-batch wall budget in the queue config, the
   mid-gate FULL upgrade, and the process-group kill across ssh.
6. **Multiple lanes and hosts (lane2, batching up to 8).** Today: `BATCH` 8 (`landq.sh:78`, runner `:17`), `LANES` 2
   (`:81`), lane 2 starts only when another batch is queued and a second lander is idle on main's scripts
   (`:795-810`), draws only lines whose `jj diff --name-only` sets do not intersect the running batch (`:589-641`),
   one push at a time via `push.mutex` (`:370-385`), a lane that finds main moved re-gates instead of refusing
   (`:646`,`:714-726`). Repo has batching per target (`integration_batches`, `README.md:72-76`) and a host-wide flock
   (`src/host-lock.ts:53`). Missing: two lanes, disjointness selection, a cross-host push mutex.
7. **Precheck.** Today: `lead-tools/precheck-line.ts:396` materializes the line with `jj workspace add -r <id>`, rsyncs
   to a shard host, runs fmt/regen/map/features/lint **plus typecheck and the budgeted unit selection** in parallel
   (`:62-81,:102-142`), names the earliest red in step order, and treats infra trouble as a warning (`:332-355`); hosts
   are picked by `pickIdleLander` (`:381`) from `DEFAULT_PRECHECK_HOSTS` (`:372`). `qadd.ts:233-243` refuses on red.
   Repo has `tooling/land-queue/precheck.sh` (same gate, one host) and `checks.*` + the cache. Missing: the operation,
   the line materialization, the host choice, and the refusal inside `landing.enqueue`.
8. **Push fast-forward only.** Today: the lander never pushes; it leaves the verified sha and `LANDED <token> <sha>`
   (`landq.sh:22-27`), the consumer checks the token against its own push lock, fetches the sha from the lander's
   clone, proves it is a fast-forward of `origin/main`, then `git push origin <sha>:main` without force
   (`landq.sh:646-668`,`:388-420`); main moving under the gate re-gates instead of forcing; two verify failures in a
   row refuse (`:741-757`); branches are deleted after the push (`:727-730`, `delete-landed.sh`). Repo has publication
   of a local landing (`integration-queue.remote`, `README.md:47,:56-68`) and `workspaces.stackLand` with
   `expectedBaseCommit`. Missing: the lander-verified-sha flow, the token/lease, the fetch retry, delete-landed.
9. **Logs per line.** Today: `lead-tools/land-runner.sh:58-61` writes `last-<bookmark>.log` per line and greps the last
   two verdict lines into `landed.log`; the lander keeps `land-gate-logs/`; the queue appends the batch output to
   `land-queue.log` and gate records to `gates.jsonl` (mirrored). Repo has `checks.get`/`checks.runs` receipts and the
   entry `note`/`firstLine` (`src/failure-line.ts`, `src/plugin.ts:476`). Missing: a per-line log the consumer owns
   (state dir, bounded tail) and `landing.logs` to read it, so a refusal is not an ssh roundtrip
   (`docs/research/land-parity-2026-12-08.md:94-102`).

## Ordered slices (smallest first)

Each slice: failing-first test, then the file set. Sizes are guesses; the first four fit one session each.
"Failing-first" names the test that must be red on `main@origin` before the slice starts, and why it is red today.
Today's baseline for every one of them: `plugins/integration-queue/src/contracts.ts:493-556` declares only
`landing.queue|history|enqueue|reorder|drop`, and `src/plugin.ts` wires only those; a test that imports
`landingRun`/`landingCancel`/`landingWait`/`landingLogs` from `../src/contracts.ts` fails to resolve the module, and a
test that goes through the kernel gets the registry's unknown-operation error instead of a result.

1. **Config + decode (2 h).** `integration-queue.fleet` grows `state`, `hosts[]` (`name`, `ssh`, `config`, `cmd`,
   `when`), `batch`, `lanes`, `budget`, `probeTtl`, `repo`, `deleteLanded`. Files:
   `src/contracts.ts:287-311` (`LandingFleet`), `src/plugin.ts`, `plugins/builtin` config row if one names the keys.
   - Failing-first: `plugins/integration-queue/test/fleet-config.test.ts` ›
     `it.live('refuses a host without ssh or cmd, and decodes the batch 8 / lanes 2 / budget 1500 s defaults')` — red
     today because `LandingFleet` (`src/contracts.ts:287-311`) holds only `queue`, `ledger`, `qadd`, `repo`, so a config
     carrying `hosts` or `batch` is an unknown key refused at decode and there is no default to assert.
2. **Ledger + one local batch (1 d).** `landing.run` claims the FIFO prefix (up to `batch`) and drives one line through
   a local stand-in gate command. Files: `src/landing.ts`, `src/landing-ledger.ts` (new), `src/contracts.ts`,
   `src/exposures.ts`.
   - Failing-first: `plugins/integration-queue/test/fleet-consumer.test.ts` ›
     `it.live('lands two queued lines in order and leaves the ledger at queued → running → pushed for each')` — red
     today because `landing.run` has no declaration and no impl anywhere in `src/`; the test cannot import it, and the
     kernel answers an unknown operation instead of a batch result (the stub-gate harness of
     `test/fleet-queue.test.ts:28-61` with `test/fixtures/fleet/` is reusable as-is).
3. **Budgets + cancel + wait (1 d).** Config budget, process-group kill, `host-failed` then requeue at most twice then
   `refused`; `landing.cancel` (queued = at once, running = kill + requeue), `landing.wait`. Files: `src/landing.ts`,
   `src/contracts.ts`, `src/landing-exposures.ts`.
   - Failing-first: `plugins/integration-queue/test/fleet-budget.test.ts` ›
     `it.live('requeues a gate that overruns a 1 s budget once, refuses it on the second kill, and settles landing.wait')`
     — red today because there is no budget key to set (`LandingFleet` has none), no kill path over ssh, and neither
     `landing.cancel` nor `landing.wait` exists to observe the settled event.
4. **Logs per line (3 h).** Per-line output file under `state/logs/`, bounded tail in the refusal detail,
   `landing.logs`. Files: `src/landing.ts`, `src/failure-line.ts`.
   - Failing-first: `plugins/integration-queue/test/fleet-logs.test.ts` ›
     `it.live('a refusal names the first failing test and the landing.logs tail carries the same line')` — red today
     because the plugin writes no per-line log (the runner's `last-<bookmark>.log` is the only one,
     `lead-tools/land-runner.sh:58-61`) and `landing.logs` is undeclared; `src/failure-line.ts` only scrapes a verdict
     it is handed.
5. **Probe, drift, failover (1.5 d).** Host probe with a cached reason + TTL, `never` hosts, drift against main's
   `land-git.sh` sha256, first-that-passes selection, failover when a host answers nothing. Files:
   `src/landing-hosts.ts` (new), `src/contracts.ts`; drift sha256 may move from `lead-tools/deploy-lander.ts:213` into
   `tooling/land-queue/`.
   - Failing-first: `plugins/integration-queue/test/fleet-landers.test.ts` ›
     `it.live('fails over from an unreachable host A, skips a stale-script host B with its reason, and reuses the cached refusal until probeTtl')`
     — red today because `src/landing-hosts.ts` does not exist, `LandingFleet` has no `hosts`/`probeTtl`, and the only
     ssh adapter in the tree is `plugins/compute-ssh`, which the queue does not import.
6. **Push fast-forward only (1 d).** `LANDED <token> <sha>` parsing, token/lease check, fetch, ff proof, no-force push,
   main-moved re-gate, two-failure refusal, delete-landed. Files: `src/landing-push.ts` (new), `src/contracts.ts`.
   - Failing-first: `plugins/integration-queue/test/fleet-push.test.ts` ›
     `it.live('pushes the lander’s sha fast-forward only: a wrong token pushes nothing, a non-fast-forward is refused with its reason')`
     — red today because the plugin has no push path at all: publication of a local landing is
     `integration-queue.remote` (`README.md:47,:56-68`) and the fleet push lives in `landq.sh:388-420`, out of repo.
7. **State mirror (1 d).** Pull map/reds/flakes/gates after a batch, push to a failover host before its first batch,
   heal a missing map, take over a stale mirror lock. Files: `src/landing-mirror.ts` (new).
   - Failing-first: `plugins/integration-queue/test/fleet-mirror.test.ts` ›
     `it.live('heals a host directory with no map from the mirror and takes over a dead lane’s lock after 30 s')` — red
     today because `src/landing-fleet.ts` only reads the ledger (`:37,:150,:184`); no module copies state between
     hosts, so the test's temp "host" stays empty.
8. **Precheck as an operation (1.5 d).** Port `precheck-line.ts` steps onto `checks.*` + a line materialization through
   `workspaces.create`-style jj calls, host chosen by config, infra trouble a warning; `landing.enqueue` refuses on red
   and `qadd.sh` delegates. Files: `src/landing-precheck.ts` (new), `src/landing.ts:147-215`,
   `tooling/land-queue/precheck.sh` (thin wrapper).
   - Failing-first: `plugins/integration-queue/test/fleet-precheck.test.ts` ›
     `it.live('refuses a red fmt on the stub host and leaves the queue file byte-identical, then enqueues when the host is unreachable')`
     — red today because `landing.enqueue` shells out to `qadd.sh` (`src/landing.ts:147-215`), so the precheck runs in a
     script outside the kernel and there is no in-repo step to make red or to warn from.
9. **Lanes + batch 8 (1.5 d).** Two lanes with disjoint changed-file sets, lane-2 start conditions, one push at a time.
   Files: `src/landing.ts`, `src/landing-push.ts`.
   - Failing-first: `plugins/integration-queue/test/fleet-lanes.test.ts` ›
     `it.live('gates two disjoint batches concurrently, never pairs a batch sharing a file, and re-gates the second push')`
     — red today because batching exists only for thread workspaces (`integration_batches`,
     `README.md:72-76`); the fleet path has no lane, no disjointness selection and no push to serialise.
10. **Retire (0.5 d).** `landq.sh` becomes a shim over `notre landing run` / `notre landing status`, `lead-tools` keeps
    `qadd.sh` only, `plans/09-decisions.md:186-188` updated, `tooling/land-queue/landq.sh` deleted or marked as the
    scripts' source. Files: `tooling/land-queue/landq.sh`, `tooling/land-queue/README.md`, `plans/09-decisions.md`.
    - Failing-first: `plugins/integration-queue/test/fleet-retire.system.test.ts` ›
      `it.live('landq.sh shim: status --json and wait --timeout keep the documented exit codes over the plugin consumer')`
      — red today because `tooling/land-queue/landq.sh` is the 597-line consumer snapshot, not a shim, and it has no
      mode that delegates to `notre landing run`; the exit-code contract the shim must keep has no implementation to run.

Hard rule for every slice: no host name and no home path in code. Config carries absolute paths and ssh aliases, and a
missing key is an error naming the setup command (`lead-tools/briefs/00-rules.md:26`). Today's offenders to remove:
`lead-tools/qadd.ts:29-30`, `lead-tools/land-runner.sh:12-16`, `lead-tools/land.sh:7-10`,
`lead-tools/precheck-line.ts:156-157,:372`, `lead-tools/deploy-lander.ts:29-33`.

## Open questions for the Opus planner

1. **Entry model.** One store with `kind: 'thread' | 'line'`, or a fleet line as a second entry type in the same
   plugin? Sharing wants one (batch/ledger/push are identical), the two unit types differ (`workspaces.stack` vs a
   commit id). Pick one before slice 2.
2. **Who gates.** (a) run `checks.run` on the queue host against the rebased stack, ssh only for remote shard work;
   (b) keep `land-git.sh` on the lander and ssh the whole gate; (c) make the lander run a notrecode kernel.
   (a) is repo-native and testable but moves the gate onto the Mac; (b) is today's shape and needs the scripts to stay.
   The answer decides slices 1, 5, 6 and whether `tooling/land` becomes the lane driver.
3. **Ledger: file or SQLite.** Decision row 187 promises the scripts and the plugin share the files; a SQLite-only
   ledger breaks `landq.sh status` during migration. Proposal: append-only file stays the durable log, SQLite a
   rebuildable projection. Confirm before writing slice 2.
4. **Consumer host.** A plugin pump needs a live `notre serve`; the fleet must drain overnight unattended. Detached
   durable run (`runs.start` + a supervisor), a launchd/Nix unit, or both? Who restarts it after a reboot?
5. **Budget number.** `landq.sh` allows 1500 s a batch; `plans/09-decisions.md:185` says 3–6 min. Which one is the
   contract, and is the second the target once the gate is repo-native?
6. **Depth of step 2.** Does it also take `main-check.sh`, `delete-landed.sh`, `import_legacy`
   (`landq.sh:513`) and the lander deploy (`lead-tools/deploy-lander.ts`), or do those stay scripts? Each is a day.
7. **Ssh transport.** Reuse `plugins/compute-ssh`'s adapter, or the queue own `ChildProcessSpawner` calls with a host
   list? A lander without notrecode must stay a valid target either way.
8. **Queue host vs lander.** Does the queue host keep the bare repo + push role (`LANDQ_REPO`, `landq.sh:125`), or does
   the push move to the plugin's own remote settings (`integration-queue.remote`)?

## Out of scope

1. Editing `lead-tools/land-queue.txt`, queueing a line from this plugin, or changing `qadd`'s refusal rules (rules 27,
   30, 31 in `lead-tools/briefs/00-rules.md`).
2. Nix, host setup, lander renames, `emi`'s role, `deploy-lander` runs (owned by `fleet-machine-change`).
3. `plugins/fleet`'s worker model, microVMs, GitHub Actions or hosted CI parity.
4. Signed per-landing attestations, an SDK, `land verify` (`docs/research/land-parity-2026-12-08.md:120-127`).
5. The `test-select` budget algorithm, lint caps, bundle budgets, and the 3-min gate target itself (`plans/09:185`).
6. `reviews.accept` / backlog routing through the queue (`plugins/integration-queue/README.md:205-207`) and the
   NOTREcode rename.
7. Multi-project or multi-repo landing — one repo, one target, as today.

## Verification of this document only

No code, no test run, no build (rules 28 and the brief's hard rules). The claims that ground each "red today" were read
on `main@origin` `96e2de90`: `src/contracts.ts:493-556` (the five `landing.*` declarations), `src/landing.ts:147-215`
(enqueue via `qadd.sh`), `src/landing-fleet.ts:37,:150,:184` (ledger reads), and the absence of `src/landing-hosts.ts`,
`src/landing-push.ts`, `src/landing-mirror.ts`, `src/landing-ledger.ts`, `src/landing-precheck.ts` in
`plugins/integration-queue/src/`.
