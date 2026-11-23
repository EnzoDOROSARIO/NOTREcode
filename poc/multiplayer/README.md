# poc/multiplayer

Proves **P05 — multiplayer from day 1 with general participants** and **live reads** ([plans/04-federation-multiplayer.md](../../plans/04-federation-multiplayer.md), [plans/01-operations.md](../../plans/01-operations.md#streams-and-subscriptions)).

## What it proves

| Claim                                                                                                                                                                                                                           | Where                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| One installation server exposes kernel operations over a generic JSON protocol (WebSocket for all kinds, HTTP for unary)                                                                                                        | [server.ts](src/server.ts), [protocol.ts](src/protocol.ts)                                         |
| Inputs and outputs cross the wire encoded/decoded with each operation's own Schema; no per-operation transport code                                                                                                             | `kernel.invokeEncoded` / `streamEncoded` in [server.ts](src/server.ts), [client.ts](src/client.ts) |
| Bearer token → `Participant {id, kind}`; unknown tokens refused on both transports                                                                                                                                              | test `participants authenticate…`                                                                  |
| Two humans (WS), one agent (server-side run + remote WS agent) and one webhook (HTTP) share one thread                                                                                                                          | test `humans, an agent and a webhook share one thread…`                                            |
| Every message records provenance: author, `onBehalfOf`, `correlationId`, stamped from the invocation, never from the payload                                                                                                    | `threads/log` impl in [plugins.ts](src/plugins.ts)                                                 |
| Agent replies inherit the causing message's correlation id and act `onBehalfOf` its author                                                                                                                                      | [agent-run.ts](src/agent-run.ts)                                                                   |
| A participant-matched `finalize` (`match.participant: 'agent'`) on a live subscription redacts snapshot **and** deltas for agents only; `explain` shows it applied for agents and skipped (`participant kind human`) for humans | `redaction/agents-see-redacted` in [plugins.ts](src/plugins.ts)                                    |
| The run continues when every client disconnects; a reconnecting client gets a gap-free catch-up snapshot from its last seq, then live deltas                                                                                    | test `the run continues with no client connected…`                                                 |
| Presence (`attended` / `unattended`) is an XState v6 actor, readable through the `presence.get` operation                                                                                                                       | [presence.ts](src/presence.ts)                                                                     |
| Fan-out latency for 50 subscribers on one thread                                                                                                                                                                                | [fan-out.ts](src/fan-out.ts), [fan-out-bench.ts](fan-out-bench.ts)                                 |

Layout: `messages.ts` (contracts), `thread-store.ts` (single-writer ordered log per thread + PubSub), `plugins.ts` (threads, redaction, presence plugins), `installation.ts` (wiring), `server.ts` / `client.ts` (transport), `agent-run.ts` (server-side agent participant).

## Run

```sh
pnpm exec vitest run poc/multiplayer           # 4 tests, real sockets on 127.0.0.1
node poc/multiplayer/fan-out-bench.ts 50 500   # subscribers, messages
```

## Measured (Apple M4, 24 GB, Node v24.11.1, 2026-11-23)

`pnpm exec vitest run poc/multiplayer` → 4 passed, ~2.2 s wall (including pnpm startup).

Fan-out: one human sends `messages.send` over its socket, one message at a time; latency is from just before the send to the decoded `Delta` on each subscriber's socket. Server and all clients share one Node process and event loop. `agents` subscribers go through the redaction finalizer.

`node poc/multiplayer/fan-out-bench.ts 50 500`, two runs (Effect `HttpServer` + `Socket` transport):

| run | subscribers | agents | samples | p50     | p99     | max     |
| --- | ----------- | ------ | ------- | ------- | ------- | ------- |
| 1   | 50          | 0      | 25 000  | 2.63 ms | 4.65 ms | 5.76 ms |
| 1   | 50          | 25     | 25 000  | 2.62 ms | 4.49 ms | 5.57 ms |
| 2   | 50          | 0      | 25 000  | 2.54 ms | 4.43 ms | 4.95 ms |
| 2   | 50          | 25     | 25 000  | 2.40 ms | 4.30 ms | 6.03 ms |

The earlier hand-written `ws` + `node:http` transport measured p50 1.93–2.99 ms, p99 8.60–10.33 ms, max 17.74–69.90 ms on the same machine: p50 is unchanged, the tail is about half. The Effect socket coalesces frames that arrive in the same tick into one pull, which likely explains the tighter tail (not isolated).

An earlier vitest variant (100 messages, 50 subscribers, 25 agents) printed p50 = 2.07 ms, p99 = 4.79 ms; the test now only proves delivery (4 subscribers, 2 of them agents, 5 messages) and the numbers come from the bench. The redaction finalizer has no measurable cost at this size. The p50 is mostly one event-loop round of 50 socket writes + 50 frame decodes, all in one process; a separate client process would lower it.

## Platform

No `node:*` imports except one: `createServer` from `node:http`, passed to `NodeHttpServer.make` in [server.ts](src/server.ts) (no factory-free variant exists in `@effect/platform-node` 4.1.5).

1. Server: `effect/http` (`HttpServerRequest`, `HttpServerResponse`, `HttpServer.formatAddress`) on `NodeHttpServer.make`; WebSockets through `HttpServerRequest.upgrade`, read with `Socket.readerString`, written with `socket.writer`.
2. Client: `Socket.makeWebSocket` with `authorization` handshake headers. It needs a `Socket.WebSocketConstructor`; tests (`it.layer`) and the bench provide `NodeWS.layerWebSocketConstructor` (the `ws`-backed constructor, which sends headers and reports the refused handshake's status).
3. The package no longer depends on `ws` directly.

Gaps found:

1. `NodeHttpServer` creates its `WebSocketServer` lazily at the first upgrade and registers its release then, so on shutdown that release runs before the serve finalizer that closes upgraded sockets. With `ws`'s default client tracking, `wss.close` waits for those sockets and the scope never closes. The server passes `websocket: { clientTracking: false }`; without it every test hangs at teardown while a client is still connected.
2. A refused handshake surfaces as `SocketOpenError` with no status code. The client maps it to `Unauthorized` by matching `401` in the `ws` error message ("Unexpected server response: 401"). A browser `WebSocket` exposes nothing, so a browser client could not tell a refused token from a network failure.

## DX notes

1. The kernel's `AnyOperation` registry plus Schema contracts is enough for a fully generic transport. The dispatcher was ~80 lines (lookup, kind guards over `any`-typed aliases, decode, encode, an ad hoc `RequestFailed` mapping); it is now two calls to `kernel.invokeEncoded` / `streamEncoded`, and failures travel as the kernel's `WireError` (HTTP status by tag: unknown or wrong-kind operation 404, bad input 400, denial 403). Adding an operation needs no transport change.
2. `CurrentInvocation` must be provided on the **whole stream** (`Stream.provideService`), not on the effect that builds it: the kernel reads it when the stream starts. Easy to get wrong; it fails silently (participant-matched contributions just don't apply, the default `local` participant is used).
3. The subscription element is a tagged `Snapshot | Delta` union defined by the plugin. A `finalize` map runs per element, so the redaction projection has to switch on both tags itself. One pure projection for both, as the plan sketches, would be less error-prone.
4. Subscribe-then-read-snapshot inside the impl (PubSub subscribe before slicing the log, drop deltas with `seq <= cursor`) gives a gap-free and duplicate-free handoff without locks, because append and publish happen in one synchronous step.
5. XState v6 fit presence well: two states, shallow context patches, no casts. It is overkill for this alone but gives the `unattended` state a name the run logic and UI can observe.
6. Test race found while writing: `client.subscribe` sends its `Subscribe` frame only when the stream is first pulled, so a forked subscriber can miss "live" sends that follow immediately (they land in its snapshot instead). Tests wait for the `Snapshot` before sending.

## Limitations

1. Thread log is in memory; "the run continues" means across client disconnects, not process restarts (durability is poc/durability's job).
2. Tokens are a static map; no key-based identity, no UCAN, no per-thread authorization (any participant can read/post any thread).
3. One installation; no federation, no authority handoff.
4. No backpressure: the per-thread PubSub is unbounded and slow sockets buffer in the server's WebSocket.
5. No multicast: each subscriber runs its own plan (needed anyway when plans differ per participant, as with redaction).
6. `onGenerationChange: 'restart'` resubscribes with the original `after`, so a reload re-sends a snapshot; clients must dedupe by `seq`. Not exercised here.
7. Correlation ids are client-provided when present; nothing stops a client from reusing another's.

## Recommended kernel / plan changes

1. ~~Export a kind-narrowing helper or a by-id dispatch~~ Adopted: the kernel provides `invokeEncoded` / `streamEncoded` (and `operation(id)`, `isUnaryOperation` / `isStreamingOperation`); the local `any` aliases and guards are gone.
2. **First-class subscription shape**: let a `subscription` operation declare `snapshot` and `delta` Schemas, and add a projection contribution applied to both, so decorators like redaction cannot forget one side (plan 01 "Subscription decorators supply `{ snapshot, delta }` mappers").
3. **Standard resume token for subscriptions** (cursor in, cursor out) instead of each operation inventing `after`/`cursor`; the kernel's `restart` resubscription could then resume from the last delivered cursor instead of replaying.
4. **Multicast key must include the plan hash** (plan 01 already says `(opId, planHash, inputKey)`): participant-matched contributions make plans differ per participant kind, so sharing by `(opId, input)` alone would leak the unredacted view to agents.
5. **Document that `CurrentInvocation` is read at stream start** in `Kernel.stream`, or take the invocation as an explicit `InvokeOptions` field for transports.
6. Plan 04: record that provenance must be stamped server-side from the authenticated invocation, and that the delegation chain (`onBehalfOf`) is set by the run, not by the caller.
