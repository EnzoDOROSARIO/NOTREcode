# Fleet scripts — what became tooling/fleet-lead, what stayed out

> Versioned 2026-11-29 from the lead thread's working copy: the fleet shell scripts (`land-one.sh`, `land-queue.sh`,
> `queue-once.sh`, `queue-lock.sh`, `queue-loop.sh`, `land-git.sh`, `land-remote.sh`, `import-branches.sh`,
> `auto-import.sh`, `auto-fix.sh`, `launch-pending.sh`, `relay-<host>.sh`, `run-vibe.sh`, `run-vibe-resume.sh`,
> `dispatch-batch.sh`, `run-remote.sh`, `integrate-series.sh`, `briefs-fix-template.md`) and its `plans/next-ten*`,
> `plans/next-twenty-*` work-order batches. Hostnames, ssh targets, absolute paths and per-host caps are out of the
> repository by construction: they now live in the owner's `fleet.json`.

Status: `DECIDED` — the portable logic lands as [tooling/fleet-lead](../../tooling/fleet-lead/README.md); the machine
glue stays out. Landing itself was already versioned: `node --run land` (`tooling/land`) replaced `land-one.sh` earlier,
and this file does not duplicate it.

## Why a tool, not prose

The scripts encoded four decisions that are worth keeping and four that are one machine's layout:

| Script logic | Kept | Where |
| --- | --- | --- |
| Which hosts exist, their repo/worktree/log paths, how many sessions each admits, which are read-only | **kept** as config | `fleet.json` → `hosts[]` |
| The landing gates and their order | **kept** as config | `fleet.json` → `gates` |
| Branch prefixes an executor owns, and prefixes a read-only host keeps local | **kept** as config | `branchPrefixes`, `relaySkip` |
| The queue file's line format, the duplicate-workspace hazard, re-queue ordering | **kept, as tested code** | `queue.ts` |
| Cap-aware placement ("start the next session on the host with room") | **kept, as tested code** | `placement.ts` |
| The relay: fetch a read-only host's worktree head into a staging ref, force-push it home | **kept, as argv** | `relay.ts` |
| Rebase + gates + bookmark + push, with postconditions | already landed | `node --run land` |
| `tmux`, launchd labels, `~/wt` layout, nix PATH preambles, per-host caps in bash arrays, `pkill`-adjacent process handling | **out** | owner's wrappers |
| `dispatch-batch.sh`'s plan-section parsing and branch naming | **out** | a planner convention; the orders are prose per repo |
| `auto-fix.sh`'s "render a brief from a failing verdict" | **out** | a prompt, not a contract; the verdict line is already machine-readable |
| `briefs-fix-template.md`'s third copy of the gate list | **out** | `fleet.json` → `gates` |

Two decisions the shell got wrong and the tool makes explicit:

1. **One scheduler, not two.** `queue-once.sh` (launchd) and `queue-loop.sh` (a 45 s loop) both drained the same file
   under the same lock. The tool owns neither; the README says the cadence is the owner's, and a wrong cadence cannot
   corrupt the queue because the tool never writes a verdict.
2. **A duplicate queue line is an error.** `land-queue.txt` was moved into a work file and truncated, so a crash could
   leave one workspace queued twice — a second land of the same commits. `queue list` now refuses it, and `queue add`
   moves a re-queued workspace to the end instead of adding a second line.

## The pipeline the work-order batches described

`plans/next-ten*` and `plans/next-twenty-*` are batch files; they are not versioned, and their durable content is this
loop:

1. **Plan.** A read-only planner reads the repo and the tracker, then writes one mechanical order per chunk: owned
   files, a failing-first check, the gate command, a landing line, and the traps that would make an executor cheat.
2. **Dispatch.** Each order becomes one brief and one executor session in its own workspace off `main@origin`, placed
   on the host with room (`fleet place`). Sessions never share a workspace, a home or an artifact prefix; the one time
   they did, a build deleted a sibling's `dist/` (see `plans/work/dogfood-2026-11-29.v2026-11-29.md`).
3. **Collect.** The executor pushes a branch. Any branch with new commits above `main@origin` becomes one queue line.
4. **Land.** `node --run land` lands one workspace at a time, gated, and proves the push. A conflict or a red gate is a
   verdict, never a partial push.
5. **Repair.** A failing verdict becomes a fix brief; the fixed branch re-enters the queue when its tip moves.
6. **Audit.** A periodic sweep of session logs and unlanded workspaces finds work that stopped without a verdict.

The owning skill is `.agents/skills/plan-and-delegate` (planner→executor contract, landing checklist, periodic audit).
This file adds only the fleet side: where sessions fit, what is queued, and how a read-only host's branch gets home.

## What lands with this file

1. `tooling/fleet-lead/` — config Schema and rules, queue parse/enqueue, cap-aware placement, relay argv, a `fleet`
   script, and 24 unit tests (`pnpm exec vitest run tooling/fleet-lead`).
2. No hostname, ssh target or personal path anywhere in it: `fleet.example.json` uses `alpha`/`beta`/`gamma` and `~/dev/example`.
3. No secret is read; a session's credentials stay in the environment of the owner's own launch command, named there.

## Fleet incident follow-up

| Decision | Status | Reason |
| --- | --- | --- |
| Adapt the lead's landing, placement, import and hygiene scripts into configured tooling | DECIDED | Preserve the operational lessons without checking in host names or paths. |
| Re-gate after a push race changes the staged tree | DECIDED | A previously green tree does not prove the rebased tree. |
| Identify session ownership before cleanup | DECIDED | Path-only process matching can kill unrelated work; uncertainty must fail closed. |

Resume here: the decisions have code and tests (bisection, landing runner, host lock with a real `ps` reclaim probe, disk
fail-closed placement, sweep grace, glob quoting, preservation plans). What is left is wiring: a scheduler that owns the
authority to land, lock and install the KeepAlive agent, plus the per-host probes (sessions, free disk) that feed these
decisions.

## Open

1. Live session counts are input (`--active host=n`), not probed: a probe needs ssh plus a per-host command, and the
   right command differs per host (tmux, systemd, ps). That is a follow-up with a fixture, not a guess.
2. `branchPrefixes` is informational until a discovery command uses it; discovery would have to push, which this tool
   deliberately never does.
