# Proofs of concept

One PoC per major `MUST`. None import `node:*`: platform access goes through Effect services (FileSystem, Path, effect/process, effect/http, effect/socket, effect/crypto, effect/sql). The only exception is `createServer` from `node:http`, imported in each Node HTTP entry point because `NodeHttpServer` 4.1.5 requires it. Each folder's README has what it proves, how to run it, measured numbers and limitations. Numbers come from an Apple M4 running Node 24.11.1. The startup PoC ran while the machine was heavily loaded.

| PoC                                    | Proves                                                   | Key result                                                                                                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [packages/kernel](../packages/kernel)  | P01 universal operations, P02 parity, composition        | 14 tests. A plan with no contributions costs 0.66 µs per call (a bare Effect call costs 0.09 µs). With admit + around + finalize, 2.8 µs                                                                                 |
| [hmr](hmr)                             | P09 server plugin hot reload, version history and revert | About 60 ms from save to serving. Every version is stored by content hash. A version that throws defects during probation is reverted automatically; `plugins.revert` restores any earlier version, also after a restart |
| [web-hmr](web-hmr)                     | Foldkit UI as a plugin, frontend + server HMR            | Editing a server plugin shows up in 66 ms on the same socket with no page reload. Editing a UI module shows up in 150 ms and keeps the draft, but the page reloads fully and the socket reconnects                       |
| [durability](durability)               | P04 durable runs                                         | Survives kill -9 without duplicate side effects; approval waits survive a restart. A durable activity adds about 0.06 ms with the custom journal, 0.69 ms with effect/workflow                                           |
| [multiplayer](multiplayer)             | P05 participants, live reads                             | Humans, agents and webhooks share a thread; agents get a redacted view. Fan-out to 50 subscribers: p50 about 2–3 ms, p99 about 9–10 ms                                                                                   |
| [federation](federation)               | P03 independent installations                            | Signed capabilities, revocation, moving a thread to another host without changing its id. A federated call takes 0.52 ms; a local one 0.09 ms                                                                            |
| [distributed](distributed)             | P06 performance-aware placement                          | Tiny jobs stay local. 12 files run in 1.25 s on 3 workers vs 3.1 s locally. A second sync sends only changed files (144 B). A worker killed with kill -9 is recovered through its lease                                  |
| [startup](startup)                     | P10 fast CLI                                             | rolldown bundle + compile cache: 46 ms warm, 50 MB. `bun --compile --bytecode`: 21 ms, 23 MB. Perry runs the CLI unchanged (30 ms). Porffor and scriptc can't run it yet                                                 |
| [interop](interop)                     | P11 language-neutral contracts                           | JSON Schema manifest; a Python stdio plugin with reload (+50–80 µs per call); a Python HTTP client                                                                                                                       |
| [deploy-cloudflare](deploy-cloudflare) | P10 portability, Alchemy                                 | The same kernel and plugin run in workerd on DO SQLite and on Node with node:sqlite. Alchemy stacks typecheck but have not been deployed                                                                                 |
| [observability](observability)         | P12 explain                                              | Spans record participant, scope, fallback reason and cost; budget refusals are recorded. Tracing costs nothing when its plugin is absent                                                                                 |

## Kernel changes the PoCs asked for

Adopted in `packages/kernel` (2026-11-23) and used by the PoCs:

1. **Encoded boundary**: `invokeEncoded` / `streamEncoded` look operations up by id and decode/encode with each schema's JSON codec; errors use one `WireError` union. `kernel.operation(id)`, `isUnaryOperation` / `isStreamingOperation`. Transports in interop, startup, multiplayer, web-hmr, federation and deploy-cloudflare dispatch through it.
2. **Content-addressed pins**: `kernel.pin` returns `{ identity, plugins }`, which is stable across processes; a missing behavior fails with `PlanDrift` instead of silently running the current generation; nested calls inherit the pin through `CurrentPin`. Durability stores it per run. Loaders that reload changed code must change `Plugin.version` (the hmr loader appends a content hash).
3. **Plugin services**: `setup` may require services, provided once at the entry point for every generation.
4. **Smaller**: `NoInfer` inputs, `OperationDef.version`, `explain(op, invocation, input)`, `GenerationInfo.identity` and `changes`.

Still open:

1. Subscriptions with first-class snapshot/delta schemas and resume tokens; shared feeds keyed by plan hash (multiplayer).
2. A background-work reference for `observe` (`ctx.waitUntil` on Workers) (deploy-cloudflare).
3. Peer provenance on `Invocation` (federation).
4. A shared transport package (dispatcher + typed browser client), now duplicated between multiplayer and web-hmr.
5. Restart subscriptions only when their plan hash changed (web-hmr).
