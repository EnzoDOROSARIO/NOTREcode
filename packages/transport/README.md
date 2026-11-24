# @maocode/transport

Kernel operations over the network: one Schema-defined frame protocol over WebSocket (invoke, stream, cancel) and `POST /invoke/<operation id>` for unary calls, plus a typed, auto-reconnecting client. Both server paths dispatch through `kernel.invokeEncoded` / `streamEncoded`, and failures travel as the kernel's `WireError`. Replaces the retired `poc/multiplayer` (server, client, protocol), `poc/web-hmr` (generation frames, browser client) and `poc/federation` (exposure rule) spikes; [`plugins/threads`](../../plugins/threads/README.md) hosts the data, [`apps/web`](../../apps/web/README.md) the browser client, [`plugins/federation`](../../plugins/federation/README.md) the peer transport.

The package defines no operations. It is the boundary through which every operation is called remotely.

## Exports

`@maocode/transport` (server side):

| Export                                                         | What                                                                                                                                                                                                |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serve(options)`                                               | Binds the transport on Node (`NodeHttpServer`, 127.0.0.1, free port by default). Needs `Kernel`, `Authenticate`, `Scope`. Returns `{ url, wsUrl }`.                                                 |
| `makeTransportApp(options)`                                    | The same transport as a platform-neutral HTTP app, to mount on any `HttpServer` (Bun, workerd).                                                                                                     |
| `serveSocket({ socket, connectionId, expose, helloTimeout? })` | Serves the frame protocol on one already-open `Socket` (needs `Kernel`, `Authenticate`): same first-frame auth, exposure and dispatch. `@maocode/relay` runs it over each decrypted device channel. |
| `TransportOptions`                                             | `{ expose: Exposure; helloTimeout?: Duration.Input; health?: boolean }`. `expose` is required; `health` answers `GET /health` (off by default; the runtime's server profile turns it on).           |
| `Exposure`                                                     | `ReadonlyArray<string>` of operation ids, or `(operation, participant) => boolean`.                                                                                                                 |
| `Authenticate`, `Authenticated`                                | Service: `authenticate(token) → Effect<{ participant, scope }, Unauthenticated>`.                                                                                                                   |
| `layerStaticTokens(map)`                                       | A fixed token table, for tests and single-user local installations.                                                                                                                                 |
| `ClientFrame`, `ServerFrame`, `Participant`, `GenerationInfo`  | The wire Schemas, for clients written in another language or runtime.                                                                                                                               |
| `Unauthenticated`, `Disconnected`, `ProtocolError`             | Transport errors.                                                                                                                                                                                   |

`@maocode/transport/client` (browser-safe: Effect, `effect/socket` and kernel types only):

| Export                                              | What                                                                                                                                                                   |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connect(url, { token, reconnect?, openTimeout? })` | Needs `Scope` and a `Socket.WebSocketConstructor`. Returns a `TransportClient` once welcomed; fails `Unauthenticated` (token refused) or `Disconnected` (unreachable). |
| `TransportClient`                                   | `participant`, `invoke(op, input, { correlationId? })`, `stream(op, input)`, `generations`, `status` (`connected` / `reconnecting` / `closed`).                        |
| `ClientError`                                       | `InvokeError \| Disconnected \| Unauthenticated \| ProtocolError`. `invoke`/`stream` fail with `E \| ClientError`, where `E` is the operation's own error.             |

## Usage

```ts
import { Kernel, makeKernel } from '@maocode/kernel'
import { layerStaticTokens, serve } from '@maocode/transport'

const server =
  yield *
  serve({ expose: ['threads.list', 'threads.watch'] }).pipe(
    Effect.provideService(Kernel, yield * makeKernel(plugins)),
    Effect.provide(layerStaticTokens(new Map([['alice-token', { participant: { id: 'alice', kind: 'human' }, scope: {} }]]))),
  )
```

```ts
import * as BrowserSocket from '@effect/platform-browser/BrowserSocket'
import { connect } from '@maocode/transport/client'

const client = yield * connect('ws://127.0.0.1:4000', { token })
const threads = yield * client.invoke(threadsList, { project: 'p1' })
yield * client.stream(threadsWatch, { project: 'p1' }).pipe(Stream.runForEach(render))
// provide BrowserSocket.layerWebSocketConstructor (browser) or NodeSocket.layerWebSocketConstructor (Node)
```

HTTP: `curl -X POST -H 'Authorization: Bearer <token>' -H 'x-correlation-id: …' -d '{"project":"p1"}' http://host/invoke/threads.list`. Status by `WireError` tag: `InvalidInput` 400, missing or refused token 401, `OperationDenied`/`ApprovalRequired`/not exposed 403, `ResolutionError` 404, `PlanDrift` 409, `OperationFailed` 422 (body carries the operation's encoded error). A server started with `health: true` answers `GET /health` with `{ "status": "ok" }` and no token: liveness only, no operation and no data.

## Protocol

Client → server: `Hello { token }`, `Invoke { id, operation, input, correlationId? }`, `Stream { id, operation, input, correlationId?, cursor? }`, `Cancel { id }`.
Server → client: `Welcome { participant, generation }`, `Rejected { reason }`, `Generation { generation }`, `Result { id, output }`, `Element { id, output, cursor? }`, `Complete { id }`, `Failure { id, error: WireError }`, `ProtocolError { message }`.

## Design decisions

1. **First-frame authentication, not handshake headers.** The client's first frame is `Hello { token }`. Nothing dispatches until `Authenticate` accepts it; the server then answers `Welcome { participant, generation }`. A refused token, any other first frame, or silence past `helloTimeout` (default 10 s) gets `Rejected { reason }` and close code 4401. Unlike the retired spike's `Authorization` upgrade header, this works with a browser `WebSocket`, which cannot set headers. The client can also tell a refused token (`Unauthenticated`, not retried) from a network failure (`Disconnected`, retried); the spike had to match `401` in the `ws` error text. HTTP keeps `Authorization: Bearer`.
2. **Provenance is server-side.** `CurrentInvocation` (participant, scope, correlation id) is built from the `Authenticate` result and provided around each dispatch: on the whole stream for streams, because the kernel reads it when the stream starts. Payload fields never reach it.
3. **Exposure is required and defaults to deny.** `expose` has no default. The list form allows exactly its ids. The predicate form is evaluated on every call against the current generation, with the authenticated participant. A denial is `OperationDenied { by: 'transport' }`. An unknown operation gets the same denial, so callers cannot probe which operations exist (plan 08 rule 5).
4. **Resume contract.** The kernel's `OperationDef.resume` is the authority: `resume.cursor(output)` reads an element's position from the decoded output, and `resume.from(input, cursor)` builds the input that continues after it. The server calls `cursor` on every streamed element (decoding the encoded output with the operation's JSON codec, the same codec the kernel boundary uses), puts the result in the `Element` frame, and on a `Stream` frame with a cursor decodes the encoded input, applies `from`, and encodes it again before `streamEncoded` (so the kernel still owns decoding, validation and errors). An operation without a contract keeps the older shape: the server copies an element's own `cursor` field, and a cursor resumes by setting the input's `cursor` field (a non-object input is `InvalidInput`). Both paths are tested. A stream whose elements carry no cursor restarts from its original input on reconnect; deduplicating it is up to its consumer.
5. **Reconnect.** The first connection attempt fails `connect` at once. After that, a dropped connection is retried with `reconnect` (default: exponential from 100 ms, capped at 5 s). The backoff restarts after every welcomed connection. Each connection gets its own socket (`fromWebSocket` with `disableReconnects`), so a write pending on a dead socket fails instead of reaching the next connection before its `Hello`. Calls made while reconnecting wait. A unary call in flight when the connection drops fails with `Disconnected`, because it may have run, so it is not replayed. Streams resubscribe.
6. **Typed errors.** The client decodes `OperationFailed.error` with the operation's error Schema, so a remote call fails with the same class as a local `kernel.invoke`. Kernel errors (`OperationDenied`, `InvalidInput`, …) arrive as their classes through the `WireError` Schema.
7. **Generations.** `Welcome` carries the current `GenerationInfo`; the server forwards each later generation as a `Generation` frame. `client.generations` replays the current one, then emits changes.
8. **Cancellation.** Ending a client stream or interrupting `invoke` sends `Cancel { id }`. The server interrupts that request's fiber (`FiberMap`), so the operation's finalizers run. Closing a socket interrupts everything it started.
9. **Node shutdown workaround kept.** `NodeHttpServer.make(createServer, { websocket: { clientTracking: false } })`. `NodeHttpServer` creates its `WebSocketServer` lazily and registers its release before the serve finalizer that closes upgraded sockets. With client tracking, `wss.close` would wait for those sockets forever. `createServer` from `node:http` is the package's single `node:*` import (in `node-server.ts`); `makeTransportApp` has none.
10. **Correlation ids** come from the client when given (`correlationId` field, `x-correlation-id` header). Otherwise they are `<connection>:<request id>` or `http:<uuid>`. A correlation id is a trace label, not an authority claim.

## Tests

`pnpm exec vitest run packages/transport`:

1. `test/protocol.test.ts` (unit): frame round-trip with a delegated participant chain, undecodable frames, cursor read/write (field fallback), exposure list/predicate/unknown.
2. `test/transport.system.test.ts` (real loopback sockets, `NodeSocket.layerWebSocketConstructor` = Node's built-in `WebSocket`, the same API as a browser's): auth required (bad token, frame before `Hello`, silent socket, HTTP 401), `GET /health` opt-in and token-free, provenance from the token, allowlist deny (list and predicate, WS and HTTP), typed error round-trip, stream and invoke cancel observed on the server, resume after a server restart without duplicates (a string cursor field, and a numeric `seq` cursor through a kernel `resume` contract), generation frames after `kernel.reload`.

## Open

1. **Snapshot/delta subscriptions** (plan 12 row): the transport carries whatever an operation emits. A first-class `{ snapshot, delta }` subscription shape belongs in the kernel (see "Kernel changes wanted").
2. **Pins over the wire**: `InvokeOptions.pin` is not exposed in the protocol yet, so a remote durable run cannot pin its behavior.
3. **Backpressure and limits**: no maximum frame size, no per-connection request cap, unbounded client stream queues. The server relies on `ws` pause/resume (64 KiB high-water mark).
4. **Static tokens only**: `layerStaticTokens` compares map keys. Real sessions, API keys or signed tokens (`secret:ALIAS`, UCAN) are other `Authenticate` layers. Token rotation on a live connection is not handled: a token revoked later keeps its open connection until the connection drops.
5. **Correlation ids are caller-chosen** when present (limitation carried from the retired spike). Nothing stops a client from reusing another's.
6. **Multicast**: each subscriber runs its own plan. A shared stream must key on `(opId, planHash, input)` (recommendation carried from the retired spike).
7. **Hello timeout and reconnect timing** run on the wall clock. They are configurable, and the tests use short values that wait on signals, not assertions on time.
8. **Bun/workerd**: `makeTransportApp` is platform-neutral but only exercised on Node here.

## Kernel changes wanted (not made)

1. `ParticipantKind` as an exported literal tuple (or a `Participant` Schema), so the transport does not mirror the list. Today the mirror is checked by a `Schema.Codec<Participant>` annotation.
2. `GenerationInfo` as a Schema in the kernel, for the same reason.
