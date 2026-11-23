# poc/federation

Proves **P03** (no mandatory central authority; independent installations share individual resources) and **portable identity** from [plans/04-federation-multiplayer.md](../../plans/04-federation-multiplayer.md).

## What it proves

| Claim                                                                                                               | Evidence                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installations are independent: own Ed25519 key, own sqlite file, own HTTP port, own kernel                          | [installation.ts](src/installation.ts); test 5 runs A in a **separate OS process**                                                                                   |
| Self-certifying ids: `did:key:z6Mk…` derived from the public key; resource ids embed the owner key                  | [identity.ts](src/identity.ts), `mao://<owner multibase>/thread/<id>` in [contracts.ts](src/contracts.ts)                                                            |
| A shares one thread with one participant of B through a signed capability `{resource, grantee, operations, expiry}` | `capabilities.grant` / `capabilities.accept`; the invitation round-trips through JSON (out-of-band link)                                                             |
| B's caller does not know the thread is remote                                                                       | `federation` plugin contributes an `impl` (normal strength) over `threads-local` (default) for `messages.send/list/watch`; it resolves, signs, forwards or delegates |
| A verifies request signature, audience, freshness, nonce, then the capability as an `admit` guard                   | [server.ts](src/server.ts) `authenticate`; `federation/capability` guard                                                                                             |
| A stays the single authoritative writer (sequence numbers assigned only by the host)                                | test 1: seq 1 from A, seq 2 from B; B's database has zero message rows                                                                                               |
| Databases are never merged                                                                                          | tests read each sqlite file read-only: messages exist only on the current host                                                                                       |
| Revocation: B's next call fails with `OperationDenied` (`by: <A did>:federation/capability`), nothing written       | test 2 (also: operation not in the capability → denied; another participant of B → denied)                                                                           |
| Portable identity: A hands the thread to C; resource id and B's stored reference stay valid, live watch included    | test 3: `hosting.export` fences A, pushes an owner-signed bundle to C, A's watchers get an owner-signed `ResourceMoved`; B follows it, resumes at `after = lastSeq`  |
| Hosting records are trusted only if the owner key signed them (no directory)                                        | test 3: forged host record → `InvalidRecord`                                                                                                                         |
| A peer reaches only federated operations, even with a valid signature                                               | test 4: a signed `hosting.export` request gets `403 OperationDenied`; the thread stays local                                                                         |

## Platform

No `node:*` import outside [bench.ts](bench.ts) (lint-exempt) and one adapter line. Platform services are provided once per entry point by `NodeFederationLayer` in [platform.ts](src/platform.ts): [host-process.ts](src/host-process.ts) (`NodeRuntime.runMain`), the tests and the bench.

| Need                           | Effect service                                                                                                         | Where                                                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Ed25519 keys, sign/verify      | `effect/crypto` `Signature` (`NodeCrypto.layer`), wrapped in the `KeyIdentities` service; keys stored as 32-byte seeds | [identity.ts](src/identity.ts)                                                                           |
| Nonces, thread/capability ids  | `effect/crypto` `SecureRandom.uuidV4`                                                                                  | [federation-plugin.ts](src/federation-plugin.ts), [threads-local-plugin.ts](src/threads-local-plugin.ts) |
| HTTP server                    | `effect/http` `HttpServerRequest` / `HttpServerResponse` (streamed NDJSON for watch) on `NodeHttpServer.make`          | [server.ts](src/server.ts)                                                                               |
| HTTP client                    | `effect/http` `HttpClient` (`FetchHttpClient.layer`)                                                                   | [federation-plugin.ts](src/federation-plugin.ts)                                                         |
| sqlite                         | `effect/sql` `SqlClient` via `@effect/sql-sqlite-node` (`BEGIN IMMEDIATE` transactions), one client per installation   | [store.ts](src/store.ts)                                                                                 |
| Separate host process          | `effect/process` `ChildProcess.make` (`NodeServices.layer`); scope close sends SIGTERM and waits for exit              | [spawn-host.ts](src/spawn-host.ts)                                                                       |
| Paths, temp dirs, argv, stdout | `Path.fromFileUrl`, `FileSystem.makeTempDirectoryScoped`, `Stdio.args` / `Stdio.stdout`                                | spawn-host, tests, host-process                                                                          |

Remaining `node:*` import: `createServer` from `node:http` in [server.ts](src/server.ts), the argument `NodeHttpServer.make` requires (`@effect/platform-node` 4.1.5 has no factory-less variant). `process.execPath` / `process.pid` are globals, not imports.

## Run

```sh
pnpm exec vitest run poc/federation          # 4 tests
node --no-warnings poc/federation/bench.ts 1000
```

## Measured (Apple M4, 24 GB, Node 24.11.1, loopback HTTP, 100 warmup + 1000 sequential calls)

Second of two consecutive runs (first run: same order of magnitude, federated p50 0.59 ms / 0.61 ms):

| Call                                                     | p50 ms | p95 ms | p99 ms | mean ms |
| -------------------------------------------------------- | -----: | -----: | -----: | ------: |
| local `messages.send` (A on A)                           |  0.086 |  0.143 |  0.328 |   0.103 |
| federated `messages.send` (B → A, same process)          |  0.519 |  0.739 |  1.726 |   0.566 |
| federated `messages.send` (B → A, separate process)      |  0.520 |  0.935 |  1.462 |   0.572 |
| local `messages.list` (A on A, ~2 200 rows, full decode) |  3.495 |  4.175 |  6.607 |   3.635 |

A federated write costs ~0.43 ms over a local one on loopback: two kernel invocations (B route + resolve, A guard + impl), one Ed25519 sign + one verify of the request plus one verify of the capability, canonical JSON, Schema decode on both ends, fetch keep-alive. Real networks add RTT on top. `messages.list` is slow because it decodes every row each call; unrelated to federation.

### After the Effect platform migration

Same machine and command, but measured while ~15 other agent processes ran (load average 19), so the comparison is unreliable; second of two runs:

| Call                                                | p50 ms | p95 ms | p99 ms | mean ms |
| --------------------------------------------------- | -----: | -----: | -----: | ------: |
| local `messages.send` (A on A)                      |  0.142 |  0.518 |  0.901 |   0.206 |
| federated `messages.send` (B → A, same process)     |  2.508 |  5.198 | 13.851 |   2.898 |
| federated `messages.send` (B → A, separate process) |  2.393 |  4.890 |  7.760 |   2.623 |
| local `messages.list` (A on A, growing thread)      |  5.707 |  9.949 | 17.572 |   6.240 |

Isolated micro-benchmark under the same load: one Ed25519 sign + verify costs 0.165 ms with `effect/crypto` `Signature` (`NodeCrypto`) against 0.100 ms with `node:crypto` directly. That accounts for ~0.15 ms of a federated call (1 sign, 2 verifies), not the ~2 ms gap; re-run the bench on an idle machine before drawing conclusions about `NodeHttpServer` or `SqlClient` overhead.

Tests: `vitest run poc/federation` → 5 passed, ~1.3 s total (850 ms of it spawning the host process). Mutation check: disabling the revocation lookup or the fence in `store.append` makes tests 2 and 3 fail.

## DX notes

1. **Location transparency is one `impl` contribution.** Callers invoke `messages.send` with a resource id; the federation plugin decides local vs remote. `previous` is the local writer, so the federation plugin never re-implements storage.
2. **Peer context rides in Effect context.** The server provides `FederatedRequest` and `withInvocation` (participant = remote did, correlation id from the request); the `admit` guard reads `Effect.serviceOption(FederatedRequest)`. Local calls skip capability checks with zero cost beyond a context lookup.
3. **The host dispatches through the kernel boundary.** The signed request carries `{ operation, input }` with the input encoded by the operation's own Schema; [server.ts](src/server.ts) calls `kernel.invokeEncoded` / `streamEncoded`, so it holds no per-operation code and no error mapping. Failures are the kernel's `WireError`; a domain error (`ResourceMoved`, …) crosses as `OperationFailed` encoded with the operation's error Schema, and the caller decodes it with `FederationError` and re-raises `OperationDenied` with `by` prefixed by the remote installation did, so provenance survives. Generic dispatch would also reach `hosting.export` or `capabilities.grant`, which have no capability guard, so the host denies any operation outside `FederatedOperationId` first (test 4).
4. ~~`invoke` widens literal inputs~~ Adopted: `invoke` takes `NoInfer<I>`; `confirm: true` type-checks without `as const`.
5. ~~Circular wiring through a `Deferred<KernelShape>`~~ Adopted: the server binds its port first (`bindServer` returns the url), the kernel is created with that url as a service, then `serve({ kernel })` starts handling requests. No `Deferred`.
6. The server is `NodeHttpServer.make` serving one `HttpServerRequest` → `HttpServerResponse` effect; client side uses `FetchHttpClient` + `HttpClientRequest`. `NodeHttpServer`'s default 20 s graceful shutdown made every scope close wait for open keep-alive/watch connections (test 1 took 3.1 s); `gracefulShutdownTimeout: 0` restores the old `closeAllConnections` behavior.
7. `effect/crypto` signing is effectful, so `capabilityDenial`, host-record verification and `KeyIdentity.sign` return `Effect`s. Both plugins are plain values whose `setup` yields what they need (`ThreadStore`, `LocalInstallation`, `ThreadEvents` from [services.ts](src/services.ts), plus `KeyIdentities`, `SecureRandom`, `HttpClient`); `makeKernel` requires them and [installation.ts](src/installation.ts) provides the per-installation three once. The previous `(deps) => definePlugin(...)` factories and their `FederationDeps` interface are gone.

## Limitations

1. Transport is plain HTTP on loopback; no TLS, no NAT traversal, no Iroh.
2. Revocation is checked by the current host only; revocations travel with the move bundle but a revocation issued on the old host after a move is lost (owner must send it to the new host). No revocation gossip.
3. Handoff window: between the fence on A and C finishing import, B's calls may hit `UnknownResource` on C. Export pushes before publishing `ResourceMoved`, so live watchers do not see it; direct calls can.
4. Owner-signed host records need the owner key online for each move. Key rotation / recovery is not addressed (still `OPEN` in the plan).
5. Capabilities are single-hop (no UCAN delegation chains); expiry relies on loosely synchronised clocks; nonce cache is in memory (lost on restart, replay window 60 s).
6. Participant keys live in the installation's database (`identities` table) unencrypted.
7. No redaction before sharing (plan's privacy `OPEN` item).
8. Watch resumption uses `after = lastSeq`; there is no backpressure or heartbeat for a dead TCP connection.

## Recommended kernel / plan changes

1. ~~Kernel: `invoke`/`stream` should take `NoInfer<I>`~~ Adopted.
2. **Kernel: carry a typed "peer request" slot on `Invocation`** (e.g. `invocation.via?: { installation; credential }`) instead of a plugin-private Context service, so every guard and observe tap can see that a call came from a peer without importing the federation plugin.
3. ~~Kernel: expose one `WireError` schema~~ Adopted: the wire uses the kernel's `WireError`; [wire.ts](src/wire.ts) no longer rebuilds an error union.
4. **Plan 04: adopt the handoff protocol tested here as the starting point for "authority transfer"**: fence → push owner-signed bundle (with revocations) → owner-signed host record `version+1` → `ResourceMoved` redirect carrying that record. Fencing epoch = host record version.
5. **Plan 04/08: a resolver is an operation (`resources.resolve`)**, so `did:web`, DHT/Pkarr or invitation-link resolvers are contributions; owner-signed host records with monotonically increasing `version` are the only trust rule needed.
6. **Plan 08: decide revocation propagation** (owner pushes to current host, or host pulls a revocation list signed by the owner).
