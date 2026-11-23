# poc/deploy-cloudflare — same contracts on Cloudflare Durable Objects and on a VPS

Proves **P10 portability** ([plans/00-charter.md](../../plans/00-charter.md), [plans/07-deployment-storage.md](../../plans/07-deployment-storage.md), acceptance scenario 14 in [plans/10-acceptance-validation.md](../../plans/10-acceptance-validation.md)): the maocode kernel, one threads plugin and one HTTP surface run unchanged in a Cloudflare Worker + Durable Object (SQLite storage) and in Node 24 on a VPS. Both profiles talk to SQLite through the same `SqlClient` (`effect/sql`); only the driver layer differs: `@effect/sql-sqlite-do` in the Durable Object, `@effect/sql-sqlite-node` on the VPS. Deployment is declared with Alchemy v2.

## What it proves

| Claim                                                                                                                                                                                                             | Evidence                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Same operation contracts (`threads.create`, `threads.list`, Effect Schema) and same plugin in both profiles                                                                                                       | `src/threads-contract.ts`, `src/threads-sqlite-plugin.ts` imported by both entries                    |
| (1) The worker entry bundles for workerd: one ESM file, no `node:`/`cloudflare:` imports, no `nodejs_compat` flag                                                                                                 | `src/build-worker.ts` (rolldown), `test/workerd-profile.test.ts`                                      |
| (2) It runs in local workerd (wrangler `unstable_startWorker` → Miniflare) and serves `threads.create`/`threads.list` over HTTP; DO SQLite survives a workerd restart; installations are isolated per DO instance | `test/workerd-profile.test.ts`                                                                        |
| The VPS entry serves the same HTTP contract and keeps data across a restart; errors cross as the encoded kernel `WireError` (`InvalidInput` 400, unknown operation 404)                                           | `test/node-profile.test.ts`                                                                           |
| (3) Kernel features under workerd: invoke, admit deny, observe (`forkDetach`), stream, subscription restart on `reload`, `pin` by `PinRef` and `PlanDrift` once released, `explain`, `Effect.sleep`               | `src/kernel-probe.ts`, served at `GET /__probe` by the worker and asserted all-ok in the workerd test |

## Layout

```
alchemy.run.ts                 Cloudflare stack: async Worker + ThreadsObject Durable Object (SQLite)
alchemy.vps.ts                 VPS stack: Alchemy Command.Exec → deploy/vps-deploy.sh (rsync + systemd)
wrangler.jsonc                 local workerd run of the rolldown bundle only (tests/bench); not used for deploys
src/threads-contract.ts        operation contracts (Effect Schema) + StorageFailure
src/threads-sqlite-plugin.ts   threads plugin whose setup requires SqlClient: same SQL everywhere, rows decoded with Schema
src/operations-http.ts         POST /invoke/:id → kernel.invokeEncoded, WireError → status (effect/http HttpRouter) + the kernel layer requiring SqlClient
src/worker.ts                  Worker fetch → DO per installation (x-maocode-installation header); DO hosts the kernel (HttpRouter.toWebHandler + @effect/sql-sqlite-do)
src/node-server.ts             HttpRouter.serve on NodeHttpServer + @effect/sql-sqlite-node; `node src/node-server.ts` runs it
src/kernel-probe.ts            runtime feature probe (same code in Node and workerd)
bench/request-latency.ts       sequential request latency in both profiles
```

## How to run

```sh
pnpm exec vitest run poc/deploy-cloudflare                       # both profiles, workerd included
node poc/deploy-cloudflare/src/build-worker.ts --minify           # bundle only
node poc/deploy-cloudflare/bench/request-latency.ts               # latency numbers
MAOCODE_DB=/tmp/m.db PORT=3000 node poc/deploy-cloudflare/src/node-server.ts
curl -X POST localhost:3000/invoke/threads.create -d '{"title":"Fix login","project":"p1"}'
curl -X POST localhost:3000/invoke/threads.list -d '{"project":"p1"}'
```

## Measured (Apple M4, 24 GB, Node 24.11.1, wrangler 4.167.0, workerd 1.20261123.1)

| Measure                                                                                                 | Result                                                                                                                                    | Command                                      |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Worker bundle (kernel + Effect + effect/http + effect/sql + `@effect/sql-sqlite-do` + plugin), minified | 243,805 B, 79,008 B gzip, built in 74–135 ms                                                                                              | `node bench/request-latency.ts` (logged)     |
| Same bundle unminified                                                                                  | 1,157,232 B, 265,012 B gzip                                                                                                               | `node src/build-worker.ts`                   |
| Local workerd ready (`unstable_startWorker`)                                                            | 305–347 ms cold, 92–108 ms second start; the first request per start (DO init) adds ~150 ms                                               | `node bench/request-latency.ts` (cold)       |
| Both test files                                                                                         | 2 passed, 1.4–1.7 s vitest duration at load average ~15; workerd test 0.6–0.7 s (was 1.8 s)                                               | `pnpm exec vitest run poc/deploy-cloudflare` |
| Node: 500 sequential `threads.create` over HTTP                                                         | p50 0.36–0.37 ms, p99 1.76–2.21 ms; `threads.list` (500 rows) 3.3–4.0 ms (3 of 4 runs; one outlier run: p50 0.95, p99 12.78, list 7.6 ms) | `node bench/request-latency.ts`              |
| workerd: same, Worker → DO → SQLite                                                                     | p50 2.80–3.14 ms, p99 5.54–10.01 ms; `threads.list` (500 rows) 5.4–6.4 ms                                                                 | `node bench/request-latency.ts`              |

The workerd test reuses `dist/worker.js` when none of its inputs changed: [build-worker.ts](src/build-worker.ts) `ensureWorker` keeps `dist/worker.inputs.json` with the path, mtime and size of every module rolldown reported and of the bundle, and rebuilds when any differs (an edit, a new import, a package upgrade). It still asserts the bundle has no `node:`/`cloudflare:` import, and persistence takes the one restart it needs (two workerd starts). The test speed-up also came from `@effect/platform-node` subpath imports (the barrel costs ~0.5 s to import) and `dev.watch: false`.

Before the move to `SqlClient` and `NodeHttpServer` (hand-written one-function drivers, hand-written `node:http` ↔ Fetch adapter): bundle 217,043 B / 70,799 B gzip; Node p50 0.77 ms, p99 2.83 ms; workerd p50 1.70 ms, p99 5.12 ms. The bundle grew 8 KB gzip (+12 %) for `effect/sql` and the DO client. Node got faster (p50 about half; likely the missing Fetch `Request`/`Response` round trip and the prepared-statement cache, not isolated). workerd got slower (p50 1.70 → ~2.9 ms), likely because the DO client runs every statement through `SqlClient` (statement compiler, spans, a semaphore) where the old driver called `sql.exec` directly; not profiled further. The machine was shared with other test runs, so treat differences under 1 ms as noise.

The free-plan Worker limit is 3 MB gzip (paid 10 MB), so the 79 KB bundle leaves a lot of headroom for more plugins.

## Platform

1. Storage: `SqlClient` from `effect/sql`. The VPS provides `SqliteClient.layer({ filename })` from `@effect/sql-sqlite-node`; the Durable Object provides `SqliteClient.layer({ db: ctx.storage.sql })` from `@effect/sql-sqlite-do`. The plugin setup requires `SqlClient`; `layer([threadsSqlitePlugin(...)])` requires it in turn and each profile provides its driver layer once.
2. HTTP: the same `operationRoutes` (`HttpRouter`) in both profiles. The DO serves them with `HttpRouter.toWebHandler`; Node with `HttpRouter.serve` on `NodeHttpServer.layer`. The hand-written Fetch adapter is gone.
3. Entry: `node src/node-server.ts` reads `MAOCODE_DB` and `PORT` through `Config`, runs with `Layer.launch` + `NodeRuntime.runMain` (SIGTERM interrupts and closes the server and the database), and logs the address with `HttpServer.withLogAddress`.
4. Tests: `FileSystem.makeTempDirectoryScoped`, `Path`, `HttpClient` + `FetchHttpClient.layer`, from `it.layer`. `wrangler`'s `unstable_startWorker` and rolldown stay Promise APIs.
5. Remaining `node:*` imports: `createServer` from `node:http` in [node-server.ts](src/node-server.ts) (the `NodeHttpServer.layer` argument; no factory-free variant in `@effect/platform-node` 4.1.5), and the exempt [build-worker.ts](src/build-worker.ts) and [bench/](bench/request-latency.ts). The workerd bundle has no `node:` import (`grep '"node:' dist/worker.js` finds none).

## Kernel and Effect under workerd (finding 3)

Nothing in `@maocode/kernel` or Effect 4.1.5 broke. With no compatibility flags:

1. `Effect` runtime, `Schema` decode/encode, `Context.Reference`, `SubscriptionRef`, `Stream.switchMap`, `Scope`, `Effect.forkDetach`, `Effect.sleep`, `crypto.randomUUID`: all work.
2. `effect/http` `HttpRouter.toWebHandler` runs natively: workerd already speaks `Request`/`Response`. Node serves the same routes with `HttpRouter.serve` on `NodeHttpServer`.
3. The probe's `Date.now advanced 22ms` across `Effect.sleep('20 millis')`: timers behave; workerd only freezes the clock during synchronous execution.

What needs an adapter or a design decision:

1. **Storage**: `effect/sql` already has a SQLite client for both runtimes, so the plugin writes tagged-template SQL against `SqlClient` once. Rows are decoded once with Schema in the plugin.
2. **Injecting the driver** (adopted): the plugin setup does `yield* SqlClient.SqlClient`; `threadsKernelLayer` is `layer([threadsSqlitePlugin({ adapter })])` and requires `SqlClient`, which the DO and the VPS provide with their own driver layer. The closure workaround (`makeThreadsSqlitePlugin({ sql, adapter })` and `Layer.unwrap`) is gone.
3. **HTTP transport** (adopted): one `POST /invoke/:id` route calls `kernel.invokeEncoded`, which finds the operation, decodes the body with its input Schema, runs it and encodes the output. Errors are the kernel `WireError` union, encoded with its Schema as the body; the route only maps `_tag` to a status (`OperationFailed` by the encoded error's `_tag`: `StorageFailure` → 503). The per-operation `invokeRoute` and the hand-written tag table are gone. Every unary operation the kernel loads is now reachable over HTTP; guards still apply, and a host that must hide some needs an allow-list or an `admit` guard by participant.
4. **One kernel per DO instance**: the kernel lives in the DO constructor. Generations, in-flight counts and pins are memory-only and vanish when the instance is evicted. Plugins are code, so a rebuilt generation is equivalent, but a durable run must store its `PinRef { identity, plugins }` in DO storage: the identity is a content address, so a reactivated instance with the same code serves it, and one with other code fails with `PlanDrift`.
5. **Hot reload on Cloudflare** is a deploy, not `kernel.reload`: each DO instance picks up new code on its next activation. `kernel.reload` still works inside one instance (probe proves it) but has no cross-instance trigger.
6. **Plugin setup before the first request**: `toWebHandler` builds the layer eagerly and the first request waits on it. In a DO that should be wrapped in `ctx.blockConcurrencyWhile` for async setups; the SQLite migration here is synchronous so it does not matter yet.

## Deploying with Alchemy

Alchemy is the deployment tool for every non-local profile (07-deployment-storage `DECIDED`). The local CLI never needs it. Nothing below was run against a real account: there are no credentials on this machine.

### Cloudflare (Worker + Durable Object)

`alchemy.run.ts` declares an async Worker whose `main` is `src/worker.ts` (Alchemy bundles it), binding `THREADS` to the `ThreadsObject` Durable Object class (SQLite storage, Alchemy ships the `exports` migration).

```sh
cd poc/deploy-cloudflare
pnpm exec alchemy profile                      # one-time: create a profile (OAuth or API token), stored outside the repo
pnpm exec alchemy plan                         # preview: Worker + DO namespace
pnpm exec alchemy deploy --stage prod          # prints { url }
curl -X POST "$URL/invoke/threads.create" -H 'x-maocode-installation: me' -d '{"title":"Fix login","project":"p1"}'
pnpm exec alchemy logs --stage prod
pnpm exec alchemy destroy --stage prod
```

CI: set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` and use `alchemy deploy --stage prod --yes`. R2 artifacts would be one more `Cloudflare.R2.Bucket` in `env`.

### VPS (Node + node:sqlite + systemd)

`alchemy.vps.ts` uses Alchemy's built-in `Command.Exec` resource (no cloud provider) to run `deploy/vps-deploy.sh`: rsync the repo to `/opt/maocode`, `pnpm install`, install `deploy/maocode-threads.service`, restart it and wait for `/health`. It works with any SSH-reachable host that has Node ≥ 24.11 and pnpm; state is Alchemy's `localState()` (files on the deploying machine). Alchemy re-runs it only when the memoized sources change.

```sh
cd poc/deploy-cloudflare
export MAOCODE_VPS_HOST=root@my-vps.example.com    # SSH key auth, no passwords in the repo
pnpm exec alchemy deploy --config alchemy.vps.ts --stage prod
curl "http://my-vps.example.com:3000/health"
```

For a Hetzner box provisioned by Alchemy itself, swap the `Command.Exec` for `@alchemy.run/hetzner` `Hetzner.Server` + `Hetzner.Service` (bundled with rolldown, systemd unit, `/health` gate) — not installed here.

### AWS (stub)

Not implemented. The VPS profile already runs on EC2 unchanged (point `MAOCODE_VPS_HOST` at the instance). The Alchemy-native route would be `@alchemy.run/aws` (installed, unused): an `AWS.EC2` instance or ECS service running `src/node-server.ts`, with storage either `node:sqlite` on an EBS volume (single writer) or Postgres behind the same `SqlClient` (`@effect/sql-pg`). Lambda is a poor fit for a long-lived kernel with subscriptions.

```sh
pnpm exec alchemy aws bootstrap                     # one-time per account (assets bucket)
pnpm exec alchemy deploy --config alchemy.aws.ts    # alchemy.aws.ts to be written
```

## DX notes

1. Alchemy's async-Worker form (`main` + `env`) keeps the runtime free of Alchemy code: `src/worker.ts` is a plain module, so the same file bundles with rolldown for tests. The Effect-native form (`Cloudflare.DurableObject<Self>()(...)`) would give typed RPC stubs but ties the runtime to `@alchemy.run/cloudflare`.
2. Cloudflare resources are in `@alchemy.run/cloudflare`, not `alchemy`; AWS in `@alchemy.run/aws`.
3. `unstable_startWorker` with an explicit `config` path is the most reliable programmatic runner. Without `config` it silently picks up a `wrangler.jsonc` from the cwd. It writes a `.wrangler/` temp dir in the cwd (gitignored here).
4. A plain DO class (no `extends DurableObject` from `cloudflare:workers`) works for `fetch`; wrangler warns about it only when the class is missing.

## Limitations

1. No real deploy: `alchemy.run.ts` and `alchemy.vps.ts` typecheck and import under Node, but `alchemy plan/deploy` was not run (needs credentials / a host). `deploy/vps-deploy.sh` was not run.
2. Only unary operations are exposed over HTTP. Subscriptions over the network (WebSocket hibernation in the DO, SSE on Node) are not wired; the probe proves subscriptions work inside the runtime only.
3. `observe` contributions run in a `forkDetach` fiber. In the probe they finish before the response; an observer still running after the Worker returns its `Response` may be cut off by workerd unless forwarded to `ctx.waitUntil`. Not tested.
4. No auth: the `x-maocode-installation` header picks the DO instance. Participant identity is the default local participant.
5. `bench/` is not in the root tsconfig `include`, so it is linted but not typechecked.

## Recommended kernel / plan changes

1. ~~**Kernel: let `Plugin.setup` require services.**~~ Adopted (`threadsSqlitePlugin` requires `SqlClient`). Make it `Effect<ReadonlyArray<Contribution>, unknown, Scope | R>` and let `makeKernel`/`layer` require `R`, so a profile provides storage as a `Layer` (`SqlClient`) instead of closures. This is the natural Effect seam for profile adapters.
2. **Kernel: a host hook for detached work.** Expose a `BackgroundWork` reference (default: `forkDetach`) the host can replace with `ctx.waitUntil` on Workers, so `observe` taps are not lost when a response completes.
3. ~~**Kernel: pluggable pin store.**~~ Adopted differently: pins are content-addressed `PinRef { identity, plugins }` values a durable run stores itself (in DO storage here), and a pin whose behavior is gone fails with `PlanDrift`. Original proposal: pins are in-memory; on DO eviction (or a process restart) they disappear. Let durable runs persist `{ generation, plugin versions }` through an operation or a service rather than the kernel `Map`.
4. **Plan 07:** record the storage port that worked across both profiles (`SqlClient` from `effect/sql`, with `@effect/sql-sqlite-do` / `@effect/sql-sqlite-node`, Schema-decoded rows) as the first concrete "storage capability" (transactions and leases still `OPEN`), and record that Cloudflare hot reload = deploy + DO reactivation, not `kernel.reload`.
5. **Plan 07:** record that the HTTP surface should be the Fetch API (`HttpRouter.toWebHandler`): native on workerd, Bun and Deno; Node serves the same routes through `NodeHttpServer`.
