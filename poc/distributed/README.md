# poc/distributed — performance-aware distributed `tests.run`

Proves **P06** (distributed, performance-aware execution, [plans/05-execution-durability.md](../../plans/05-execution-durability.md)): remote execution works, and a run is split across machines **only when the planner estimates it is faster**. It also touches P04: when a worker is lost, its lease expires and its shard is rescheduled.

## What it proves

| Claim                                                                                                                                                                                                                                                                                                                                                                                                                                     | Test                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Workers **dial out** over WebSocket (`effect/socket`) with a short-lived enrollment token from the `fleet.enroll` operation, then advertise their cpus, slots, tools and platform (`fleet.workers`). A forged token is denied. A worker can be a separate OS process (`worker-main.ts`): the kill -9 test boots one that way.                                                                                                             | `workers join …`, `kill -9 …`                                       |
| `tests.plan` estimates local runtime against sharded remote runtime: snapshot hashing + transfer of missing bytes + worker startup + per-shard runtime (LPT bin packing). A **remote floor** that assumes no transfer is checked first, so a tiny job stays local **without hashing the workspace**. The decision is structured: `{ chosen, reason, summary, local, remote?: { shards[], transferBytes, … }, remoteFloorMs, costModel }`. | `test/planner.test.ts`, `a tiny job stays local …`, `a slow link …` |
| A job that is big by history shards across 3 workers (`remote-cheaper`) and returns the same results (exit codes + deterministic output) as the local run. That it is also **faster** is a wall-clock claim, measured by `bench/wall-clock.ts`, not asserted.                                                                                                                                                                             | `a big job (by history) …`                                          |
| Workspace sync is content-addressed: a manifest of sha256 per file, taken from the working copy on disk, so uncommitted and untracked files are included (`node_modules`, `.git` and `.jj` are skipped). Workers keep a blob cache; the second run transfers **only** the edited file and the new untracked file.                                                                                                                         | `a second run transfers only …`                                     |
| `kill -9` of a worker mid-shard: it stops heartbeating, its lease expires (socket close is deliberately not trusted), the shard goes back in the queue, a live worker runs it, and the final result is still correct. A reply that arrives after its lease expired finds no pending request and is rejected (`StaleReplyRejected`).                                                                                                       | `kill -9 of a worker mid-shard …`                                   |

All business logic is kernel operations from one plugin (`distributed-tests`): `fleet.enroll`, `fleet.workers`, `tests.plan`, `tests.run`. `tests.run` gets its placement by invoking `tests.plan` through `Kernel`, so a plugin can replace the cost model, or guard or observe placement, without touching the runner.

## Layout

1. [src/protocol.ts](src/protocol.ts): the wire protocol (`Hello/Heartbeat/Need/Ready/ShardDone/Failed` and `Welcome/Denied/Prepare/Blobs/RunShard`), as Effect Schema, JSON over WebSocket. Blobs are base64.
2. [src/snapshot.ts](src/snapshot.ts): the content-addressed snapshot. When it reads a blob, it re-hashes the file and refuses it if the file changed after the snapshot.
3. [src/planner.ts](src/planner.ts): the cost model, LPT packing and the `Placement` schema.
4. [src/coordinator.ts](src/coordinator.ts): the WebSocket server, token enrollment, sessions, heartbeats/leases, sync and shard requests, and an event `PubSub`.
5. [src/worker.ts](src/worker.ts) + [src/worker-main.ts](src/worker-main.ts): the worker daemon. It keeps a blob cache in its own home directory and materializes each snapshot into `runs/<snapshotId>` with hard links.
6. [src/run-sharded.ts](src/run-sharded.ts): a shared shard queue that live workers pull from. A failed lease re-queues the shard. If every worker is lost, the leftovers run locally.
7. [src/run-test-files.ts](src/run-test-files.ts): runs each test file as a real `node <file>` process. The coordinator uses it for local placement, and workers use it for shards.
8. [src/tests-plugin.ts](src/tests-plugin.ts): the operations and the plugin.
9. [test/cluster.ts](test/cluster.ts): the fixture workspace (busy-wait node scripts with deterministic durations and output, one failing on purpose, 64 KB of padding data; a file's planner history can differ from its real duration). It also starts a coordinator, the kernel, N in-process workers (`runWorker` over real loopback WebSockets) and M worker OS processes.
10. [bench/wall-clock.ts](bench/wall-clock.ts): the timing numbers below, with 3 worker OS processes.

## Run

```sh
pnpm exec vitest run poc/distributed     # behavior and planner decisions, ~2.5 s
node poc/distributed/bench/wall-clock.ts  # timings, ~8 s
```

The tests assert no timings. Only the kill -9 test spawns a worker process (and has a 4 s timeout for that boot plus a 400 ms lease); everything else uses in-process workers and long leases, so a loaded machine cannot expire a live worker.

A worker can also be started by hand: `MAOCODE_ENROLLMENT_TOKEN=… node poc/distributed/src/worker-main.ts --url ws://127.0.0.1:<port> --id worker-1` (`--token` works too; `--help` lists the flags).

## Platform

No `node:*` imports and no direct `ws` dependency. The library code asks for Effect platform services; the entry points provide them once.

| Need                                                      | Effect service                                                                                       | Provided by                                                        |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Coordinator WebSocket server                              | `SocketServer` from `NodeSocketServer.makeWebSocket` (scoped), per-connection `Socket` reader/writer | `@effect/platform-node/NodeSocketServer` (wraps `ws` internally)   |
| Worker WebSocket client                                   | `Socket.makeWebSocket` from `effect/socket`                                                          | `NodeSocket.layerWebSocketConstructor` (Node's global `WebSocket`) |
| Worker processes and test-file processes                  | `ChildProcess.make` / `ChildProcessSpawner` from `effect/process`                                    | `NodeServices.layer`                                               |
| Snapshot walk, blob cache, hard links, fixture workspaces | `FileSystem` (`readDirectoryEntries`, `link`, `makeTempDirectoryScoped`, …), `Path`                  | `NodeServices.layer`                                               |
| sha256 (snapshot, blob check)                             | `Digest` from `effect/crypto`                                                                        | `NodeCrypto.layerDigest`                                           |
| Enrollment tokens, request ids                            | `SecureRandom` (`randomBytes`, `uuidV4`)                                                             | `NodeCrypto.layerSecureRandom`                                     |
| Worker CLI flags                                          | `effect/cli` `Command` + `Flag` (`--token` falls back to `MAOCODE_ENROLLMENT_TOKEN` via `Config`)    | `NodeRuntime.runMain`                                              |

Entry points: [src/worker-main.ts](src/worker-main.ts) (`NodeRuntime.runMain`) and the tests ([test/cluster.ts](test/cluster.ts) `platformLayer`). `makeDistributedTestsPlugin` returns a plain plugin whose `setup` requires the platform services (`FileSystem`, `Path`, `Digest`, `ChildProcessSpawner`); `makeKernel` inherits that requirement and the entry point provides it once (adopted kernel change; before, the factory was an Effect capturing them from its caller). Contribution `run` effects still cannot carry requirements, so setup captures the context and provides it to the snapshot and local-run effects. Gaps: Effect exposes no CPU count (the worker reports `navigator.hardwareConcurrency`) and no OS temp directory (the default worker home comes from `TMPDIR`, falling back to `/tmp`). Worker processes are spawned as process-group leaders, so `kill -9` now also kills the test processes a worker started.

## Measured (Apple M4, 10 cores, Node v24.11.1)

From `node poc/distributed/bench/wall-clock.ts` (load average ~15 from other jobs): tiny job local 66 ms vs forced remote 73 ms (warm medians of 5; local est 80, remote floor 130); big job remote 1152 ms (est 1133) vs local 2959 ms (est 3240), 2.6× faster; worker loss finished 1696 ms after kill -9 (1869 ms total, 1 shard rescheduled). Test suite: 2.3–3.0 s wall, 5/5 passed, same load (was 13.5 s with every scenario booting worker processes and asserting wall clock).

Earlier numbers, from when the tests also measured:

| Scenario                                                          | Result                                                                                                                                                                             |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tiny job: 1 file × 10 ms, local slots 1                           | Planner: local est 80 ms ≤ remote floor 130 ms → `local-below-remote-floor`, workspace not hashed. Warm medians of 3: **local 62 ms**, forced remote 77 ms (blobs already cached). |
| Big job: 12 files × 200 ms, local slots 1, 3 workers × 1 slot     | Planner: local est 3240 ms, remote est 1133 ms → `remote-cheaper`. Wall: **remote 1247 ms vs local 3116 ms (2.5× faster)**.                                                        |
| Delta sync, 3 workers                                             | First run: 9 blobs, 66 742 B per worker. After editing 1 test and adding 1 untracked file: **2 blobs, 144 B per worker**, which matches the planner's estimate exactly.            |
| Worker loss: 9 files × 250 ms, lease TTL 500 ms, heartbeat 100 ms | `kill -9` 150 ms into a shard. The run finished 1730 ms after the kill (1904 ms total), with 1 shard rescheduled and every result correct.                                         |

After the Effect platform migration (same machine, under load from parallel jobs; two runs): tiny local 65–74 ms vs forced remote 85–91 ms; big job remote 1138–2087 ms vs local 3107–3539 ms; delta sync unchanged (66 742 B, then 144 B per worker); worker loss finished 1682–1776 ms after the kill; suite 10.4–13.2 s. Importing the `@effect/platform-node` barrel costs about 300 ms per worker start, so the worker imports its submodules (`@effect/platform-node/NodeRuntime`, …).

Earlier runs on the same machine gave: tiny local 61–92 ms vs forced remote 79–106 ms; big job remote 1116–1417 ms vs local 3116–3399 ms.

Calibration: the first version used `perFileSpawnMs: 45`. The measured local cost was 3266 ms / 12 files ≈ 272 ms per 200 ms test, so the spawn cost is about 70 ms. I changed the default to 70. After that, the estimates sat within about 10 % of local wall time and about 20 % of remote wall time.

## DX notes

1. `ChildProcess.make` is scoped, so child processes are interruptible with no extra code: interrupting a shard fiber closes the scope, which terminates the test process.
2. With `Schema.fromJsonString(Union([...TaggedStruct]))`, one decode at each socket boundary gives typed messages; `Uint8ArrayFromBase64` carries the blobs.
3. A lease as `Effect.raceFirst(Deferred.await(reply), watchLease(session))` is compact. Fencing comes for free: an expired request has its pending entry deleted, so a late reply is rejected.
4. Pitfall: a `PubSub` subscription is not a `Queue`. `Queue.clear(subscription)` type-checks but throws at runtime (`reading '_tag'`). Use `PubSub.takeUpTo`.
5. The kernel's `error` schema field is easy to fill with an ad-hoc struct (`PlacementFailed`). A `Schema.TaggedError` would read better, but the operation's typed error channel works either way.
6. The first `node` spawn after starting three worker processes cost about 400 ms of cold-start noise. Wall-clock comparisons for tiny jobs need warm-up plus medians.
7. `effect/socket` closes a connection with a `CloseEvent` (a graceful close handshake); there is no `terminate()`. A lost worker's socket is therefore closed gracefully. A killed worker's TCP connection is already gone; a frozen one would linger until the close handshake times out, which does not matter because the lease, not the socket, decides.

## Limitations

1. Everything runs on one machine over loopback. Bandwidth is a constant in the cost model (50 KB/ms), not measured. Workers on the same Mac compete for the coordinator's cores, so the 2.5× speedup is a lower bound for separate machines with free CPU and an upper bound for slow links.
2. The cost model is static, and the default is calibrated by hand on this Mac. A real planner would learn per-worker `workerStartupMs` and `perFileSpawnMs` from past runs, and bandwidth from past syncs.
3. Shard assignment in the plan is advisory. At run time, workers pull from a shared queue, and each worker runs one shard at a time (it uses its slots inside the shard).
4. Blobs travel inline in one JSON message (base64, 256 MB `maxPayload` on the server; the client uses Node's global `WebSocket` defaults). There is no chunking, compression or backpressure, and the blob cache is never garbage-collected.
5. Enrollment tokens are reusable until they expire, and nothing authenticates the coordinator to the worker. Workers run arbitrary commands with no sandbox (P08 is deferred).
6. Retries are unbounded at the shard level, but if every worker is lost, the leftovers run locally. A shard that kills every worker it touches would cycle through all of them.
7. Not durable. Coordinator state (sessions, queue, results) lives in memory, so a coordinator crash loses the run. Durability is the job of `poc/durability`.
8. No dependency-cache warming (`node_modules` is skipped) and no artifact return beyond stdout, stderr and the exit code.
9. The worker-loss test does not check `StaleReplyRejected` with a live but partitioned worker (for example, SIGSTOP and then SIGCONT). The code path exists; no test covers it.

## Recommended kernel and plan changes

1. **Kernel: a per-invocation cache or context handoff between operations.** `tests.run` invokes `tests.plan`, and the snapshot that `plan` hashed has to be reused. A Placement only carries data that can be serialized, so the plugin keeps a side map keyed by `snapshotId`. A kernel `InvocationContext` (scoped to the `correlationId`), or a documented "an operation returns a handle id and the plugin owns a store" pattern, would make this explicit.
2. **Kernel: the operation `error` field should accept `Schema.TaggedError` classes ergonomically**, with an example in the fixtures. That keeps typed domain errors consistent across process boundaries.
3. **Plan 05, open question 2 (how the planner estimates cost):** propose the measured shape: `local = max over local slots of Σ(historical + spawn)`, `remote = hash + max over shards of (round trip + missing bytes / bandwidth + worker startup + Σ(historical + spawn))`, and a cheap **remote floor** (no hash, no transfer) that short-circuits tiny jobs. Make `tests.plan` its own operation, so the cost model can be replaced by a plugin.
4. **Plan 05, fleet:** record that the lease is renewed by any message, and that socket close is never treated as proof of failure. Fencing works by dropping expired request ids. Shards should be pull-based from a queue, not pushed to a fixed assignment.
5. **Plan 05, workspace sync:** a per-file sha256 manifest plus a worker blob cache is enough for deltas (144 B second sync measured). Hard-link materialization avoids copies. Chunked or streamed blob transfer, and cache garbage collection, are the next steps before a real network.
