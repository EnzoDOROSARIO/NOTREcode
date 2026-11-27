# Execution, durability, workflows and distribution

## Durability (`MUST`)

Long-running runs survive process crash, restart, disconnect, deployment and worker loss. Supported: resumable waits, timers, cancellation, retries, deduplication, timeouts, version-aware recovery.

What durability means (T:881–889):

1. Atomic activation of plugin generations.
2. Durable execution: checkpointed run history.
3. Idempotent side effects: idempotency keys, fencing, leases, reconciliation. No exactly-once for arbitrary effects. A shell command interrupted between running and recording its result may run again.

Defaults (`PREFERRED`): durable checkpoints at run/turn/activity boundaries, not persistence of every operation call (T:1932). A local query is never a durable workflow just because workflows exist. Durability backends are plugins: a local SQLite/file journal, Effect Workflow, Cloudflare Durable Objects, or others. Effect Workflow and Cluster ship as stable subpaths (`effect/workflow`, `effect/cluster`) since Effect 4.1; they stay `CANDIDATE` (their APIs are still marked unstable). The retired `poc/durability` spike (now [`plugins/runs`](../plugins/runs/README.md)) ran the same crash/approval/cancel scenarios on both a custom sqlite journal and `effect/workflow`; `effect/workflow` brings timers and compensation but no plan pinning and coarser status. Keep `runs.*` as backend-independent operations. Temporal, Restate and DBOS are references for semantics.

Durable runs pin their resolved operation plan; guards are re-evaluated against the current generation ([01-operations.md](01-operations.md#hot-reload-and-pinning)).

## Workflows and automations (`MUST`, first-class, T:2922)

1. Automation = `WHEN` (event, schedule, signal) + `IF` (composable conditions) + `THEN` (operation or workflow).
2. Trigger sources (T:3663): time, Git/JJ, threads, agents, webhooks, MCP, external services (GitHub, Linear), workers, quotas, resource events.
3. Workflow steps: activities, waits, signals, human approvals, branches, parallel steps, retries, compensations (sagas, not distributed ACID).
4. Human-in-the-loop waits last days without keeping a process or promise alive (T:3812).
5. Trigger delivery is at-least-once with deduplication; loop protection for automations that trigger themselves.
6. The workflow definition is separate from its execution backend (T:3928).
7. Testing: deterministic simulation with fake clocks.
8. Existing dshfiles run control (queue, steer, pause, resume, skip, retry) maps onto these primitives.
9. Optional visual editor; definition format `OPEN`.

Scope note: this makes the harness an embedded alternative to n8n or GitHub Actions for agent work (T:3469). It is a consequence, not a goal on its own.

## Distributed work (`MUST` remote; split runs conditional)

1. A thread can run on a known remote (another Mac, a VPS, a Raspberry Pi) or on a dynamically provisioned worker (boat.dev-style microVMs, local or remote) (T:1113).
2. One logical run may edit on machine A and run tests or builds on B and C, including on-demand test sharding (T:2914). **Only when faster or otherwise better**: the planner chooses local when remote loses. Tiny tasks are never distributed.
3. Workspace sync (T:3048–3067): snapshot uncommitted JJ state, transfer content-addressed deltas, warm dependency caches, run, return artifacts and results. Never assume a shared filesystem. REAPI (Bazel remote execution) is a `CANDIDATE` for hermetic jobs; also look at Nix and sccache.
4. Placement considers transfer cost, data locality, caches, machine capabilities, isolation, trust, cost and expected latency. Decisions are explainable.

## Fleet (`MUST` for provisioning, `PREFERRED` otherwise)

1. `<cli> worker join <url>`: an outbound authenticated connection with a short-lived enrollment credential. No port forwarding, VPN or SSH required (T:1403–1411).
2. Workers advertise architecture, tools, repositories, accelerators and trust.
3. Workers have no direct database access; laptops are not full cluster members.
4. The fleet runs parallel workloads. It does not pool RAM.
5. On-demand provisioning is `MUST` (user 2026-11-25, T:1113, T:1435–1449): a `ComputeProvider` contract with adapter plugins, SSH, Docker, Firecracker, boat.dev-like providers, cloud VMs, gone when done. Provisioned workers join like any other (`worker join`), so nothing about a worker's placement depends on how it was created. Not built yet (L8/L9 in [14-gap-audit.md](14-gap-audit.md)); the rest of this section's breadth stays `PREFERRED`.

| Status    | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DECIDED` | Run repository system and acceptance tests on CachyOS through `fleet.exec` from the caller's current jj workspace. Adopt fleet snapshots and streams and pnpm's dependency layout; use SSH only to bootstrap the ephemeral worker. A CI dispatch (see [README](../README.md#ci)) does not carry an unpushed tree. A raw SSH test command bypasses the operation the run needs to prove. See the [remaining gap](14-gap-audit.md#6-fleet-and-distributed-execution-p06-plan-05-distributed-work--fleet). |

## Open questions

1. Storage capabilities durability needs: append, CAS, transactions, leases, blobs, indexes. See [07-deployment-storage.md](07-deployment-storage.md).
2. How a planner estimates cost and latency before choosing remote execution.
3. How to validate results from remote or untrusted workers.
4. Version-aware recovery when a run's pinned plan references a plugin that was removed.
