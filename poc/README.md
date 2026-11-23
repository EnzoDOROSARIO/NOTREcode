# Proofs of concept

One PoC per major `MUST`. Each folder's README has what it proves, how to run it, measured numbers and limitations. Numbers come from an Apple M4 running Node 24.11.1. The startup PoC ran while the machine was heavily loaded.

| PoC                                    | Proves                                            | Key result                                                                                                                                                                                   |
| -------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [packages/kernel](../packages/kernel)  | P01 universal operations, P02 parity, composition | 14 tests. A plan with no contributions costs 0.66 µs per call (a bare Effect call costs 0.09 µs). With admit + around + finalize, 2.8 µs                                                     |
| [hmr](hmr)                             | P09 server plugin hot reload                      | 49 ms from saving a file to the new generation serving. In-flight calls finish on the old code; subscriptions restart on the new code; a broken edit leaves the last good generation running |
| [web-hmr](web-hmr)                     | Foldkit UI as a plugin, frontend + server HMR     | In progress                                                                                                                                                                                  |
| [durability](durability)               | P04 durable runs                                  | Survives kill -9 without duplicate side effects; approval waits survive a restart. A durable activity adds about 0.06 ms with the custom journal, 0.69 ms with effect/workflow               |
| [multiplayer](multiplayer)             | P05 participants, live reads                      | Humans, agents and webhooks share a thread; agents get a redacted view. Fan-out to 50 subscribers: p50 about 2–3 ms, p99 about 9–10 ms                                                       |
| [federation](federation)               | P03 independent installations                     | Signed capabilities, revocation, moving a thread to another host without changing its id. A federated call takes 0.52 ms; a local one 0.09 ms                                                |
| [distributed](distributed)             | P06 performance-aware placement                   | Tiny jobs stay local. 12 files run in 1.25 s on 3 workers vs 3.1 s locally. A second sync sends only changed files (144 B). A worker killed with kill -9 is recovered through its lease      |
| [startup](startup)                     | P10 fast CLI                                      | rolldown bundle + compile cache: 46 ms warm, 50 MB. `bun --compile --bytecode`: 21 ms, 23 MB. Perry runs the CLI unchanged (30 ms). Porffor and scriptc can't run it yet                     |
| [interop](interop)                     | P11 language-neutral contracts                    | JSON Schema manifest; a Python stdio plugin with reload (+50–80 µs per call); a Python HTTP client                                                                                           |
| [deploy-cloudflare](deploy-cloudflare) | P10 portability, Alchemy                          | The same kernel and plugin run in workerd on DO SQLite and on Node with node:sqlite. Alchemy stacks typecheck but have not been deployed                                                     |
| [observability](observability)         | P12 explain                                       | Spans record participant, scope, fallback reason and cost; budget refusals are recorded. Tracing costs nothing when its plugin is absent                                                     |

## Kernel changes the PoCs ask for

Ordered by how many PoCs hit them:

1. **Encoded boundary call** (startup, interop, multiplayer, federation): `invokeEncoded(id, json)` looks the operation up by id, decodes with its Schema, calls `invoke` or `stream` depending on the kind, and encodes the result. It should come with exported unary/stream kind guards and one Schema for the kernel error union that can cross the wire.
2. **Content-addressed plan identity** (durability, deploy-cloudflare): a `behaviorHash` built from plugin versions, with guards excluded, instead of generation numbers. Pinning a plan that no longer exists fails with `PlanDrift` instead of silently falling back to the current one. The pin is passed down to nested calls through a `CurrentPin` reference, and pin storage is pluggable.
3. **`Plugin.setup` may require services** (deploy-cloudflare, federation): storage drivers and the plugin's own installation handle would then be provided as Layers instead of closures or `Deferred` workarounds.
4. **Subscriptions get first-class snapshot/delta schemas and resume tokens** (multiplayer). Shared feeds are keyed by plan hash, so a participant-matched redaction cannot leak to callers who should not see it.
5. **Background-work reference** (deploy-cloudflare): `observe` runs through `forkDetach` by default and through `ctx.waitUntil` on Workers.
6. **Peer provenance on `Invocation`** (federation): a typed slot saying the call came from a peer installation.
7. **Smaller fixes**: `const I` input inference (federation), `version` on `OperationDef` (interop), importing Effect from subpaths in source runs (startup), `explain` taking an input or match key (durability).
