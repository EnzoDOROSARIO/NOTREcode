# poc/federation

Proves **P03** (no mandatory central authority; independent installations share individual resources) and **portable identity** from [plans/04-federation-multiplayer.md](../../plans/04-federation-multiplayer.md).

## What it proves

| Claim                                                                                                               | Evidence                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installations are independent: own Ed25519 key, own `node:sqlite` file, own HTTP port, own kernel                   | [installation.ts](src/installation.ts); test 4 runs A in a **separate OS process**                                                                                   |
| Self-certifying ids: `did:key:z6Mk…` derived from the public key; resource ids embed the owner key                  | [identity.ts](src/identity.ts), `mao://<owner multibase>/thread/<id>` in [contracts.ts](src/contracts.ts)                                                            |
| A shares one thread with one participant of B through a signed capability `{resource, grantee, operations, expiry}` | `capabilities.grant` / `capabilities.accept`; the invitation round-trips through JSON (out-of-band link)                                                             |
| B's caller does not know the thread is remote                                                                       | `federation` plugin contributes an `impl` (normal strength) over `threads-local` (default) for `messages.send/list/watch`; it resolves, signs, forwards or delegates |
| A verifies request signature, audience, freshness, nonce, then the capability as an `admit` guard                   | [server.ts](src/server.ts) `authenticate`; `federation/capability` guard                                                                                             |
| A stays the single authoritative writer (sequence numbers assigned only by the host)                                | test 1: seq 1 from A, seq 2 from B; B's database has zero message rows                                                                                               |
| Databases are never merged                                                                                          | tests read each sqlite file read-only: messages exist only on the current host                                                                                       |
| Revocation: B's next call fails with `OperationDenied` (`by: <A did>:federation/capability`), nothing written       | test 2 (also: operation not in the capability → denied; another participant of B → denied)                                                                           |
| Portable identity: A hands the thread to C; resource id and B's stored reference stay valid, live watch included    | test 3: `hosting.export` fences A, pushes an owner-signed bundle to C, A's watchers get an owner-signed `ResourceMoved`; B follows it, resumes at `after = lastSeq`  |
| Hosting records are trusted only if the owner key signed them (no directory)                                        | test 3: forged host record → `InvalidRecord`                                                                                                                         |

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

Tests: `vitest run poc/federation` → 4 passed, ~0.6 s total. Mutation check: disabling the revocation lookup or the fence in `store.append` makes tests 2 and 3 fail.

## DX notes

1. **Location transparency is one `impl` contribution.** Callers invoke `messages.send` with a resource id; the federation plugin decides local vs remote. `previous` is the local writer, so the federation plugin never re-implements storage.
2. **Peer context rides in Effect context.** The server provides `FederatedRequest` and `withInvocation` (participant = remote did, correlation id from the request); the `admit` guard reads `Effect.serviceOption(FederatedRequest)`. Local calls skip capability checks with zero cost beyond a context lookup.
3. **Guard denials are typed and serializable.** `OperationDenied` crosses HTTP as a Schema-encoded `WireError`; B re-raises it with `by` prefixed by the remote installation did, so provenance survives.
4. **`invoke` widens literal inputs**: `confirm: true` infers `boolean` and fails against `Schema.Literal(true)`; tests need `true as const`.
5. Circular wiring: the federation plugin needs the server URL, the server needs the kernel. Solved with a `Deferred<KernelShape>`; a kernel-provided "self" handle would remove that.
6. `effect/http` 4.1.5 has no Node server adapter (that lives in `@effect/platform-node`, not installed); [server.ts](src/server.ts) bridges `node:http` by hand. The client side uses `FetchHttpClient` + `HttpClientRequest`.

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

1. **Kernel: `invoke`/`stream` should take `const I` or `NoInfer<I>`** for the input so literal schema fields (destructive opt-in `confirm: true`) type-check without `as const`.
2. **Kernel: carry a typed "peer request" slot on `Invocation`** (e.g. `invocation.via?: { installation; credential }`) instead of a plugin-private Context service, so every guard and observe tap can see that a call came from a peer without importing the federation plugin.
3. **Kernel: let a typed operation error be part of the `InvokeError` wire union** or expose one `WireError` schema; today each transport rebuilds `OperationDenied | ApprovalRequired | ResolutionError | InvalidInput` plus domain errors.
4. **Plan 04: adopt the handoff protocol tested here as the starting point for "authority transfer"**: fence → push owner-signed bundle (with revocations) → owner-signed host record `version+1` → `ResourceMoved` redirect carrying that record. Fencing epoch = host record version.
5. **Plan 04/08: a resolver is an operation (`resources.resolve`)**, so `did:web`, DHT/Pkarr or invitation-link resolvers are contributions; owner-signed host records with monotonically increasing `version` are the only trust rule needed.
6. **Plan 08: decide revocation propagation** (owner pushes to current host, or host pulls a revocation list signed by the owner).
