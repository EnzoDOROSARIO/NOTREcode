# @maocode/threads

Threads, messages and presence as a plugin over SQLite. Ported from `poc/multiplayer` (provenance, snapshot + delta watch, presence actor, agent redaction), `poc/deploy-cloudflare` (threads on `SqlClient`) and `poc/startup` (threads operations).

## What it provides

| Entry                        | Exports                                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `@maocode/threads`           | `threadsPlugin` (setup needs `SqlClient`), `agentRedactionPlugin(options?)` (optional)                                          |
| `@maocode/threads/contracts` | Operation definitions, Schemas (`Thread`, `Message`, `MessagePart`, `ParticipantRef`, `Presence`, events), errors, `operations` |

Other plugins and apps import `contracts` only; they never import the implementation.

| Operation           | Kind         | Notes                                                                                                   |
| ------------------- | ------------ | ------------------------------------------------------------------------------------------------------- |
| `threads.create`    | mutation     | `createdBy` from the invocation                                                                         |
| `threads.get`       | query        | archived or not                                                                                         |
| `threads.list`      | query        | by `project`; archived left out unless `includeArchived`; most recently updated first                   |
| `threads.watch`     | subscription | `Snapshot`, then `Upserted` / `Removed`                                                                 |
| `threads.rename`    | mutation     | reversible by renaming again                                                                            |
| `threads.archive`   | mutation     | hidden, read-only, nothing deleted; idempotent                                                          |
| `threads.unarchive` | mutation     | reverses `threads.archive`                                                                              |
| `messages.send`     | mutation     | `author`, `onBehalfOf`, `correlationId` stamped from `CurrentInvocation`; the input has no such fields  |
| `messages.list`     | query        | cursor pages by `seq`, `order: 'asc' \| 'desc'`, `limit` 1–500 (default 50), `next` or `null`           |
| `messages.watch`    | subscription | `Snapshot` after `cursor`, then `Delta`s; every element carries `cursor` (= seq). Resume contract below |
| `presence.get`      | query        | `attended` / `unattended` and the participants watching one thread                                      |

Errors are typed and say how to recover: `ThreadNotFound`, `ThreadArchived`, `ThreadsStorageFailure` (each has a `hint`). Over the wire they arrive as `OperationFailed` with the encoded error.

## Use

```ts
import { makeKernel, withInvocation } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'

const program = Effect.gen(function* () {
  const kernel = yield* makeKernel([threadsPlugin])
  const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix login' })
  yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'hi' }] })
}).pipe(withInvocation(invocation), Effect.provide(node({ filename: 'mao.db' })), Effect.scoped)
```

Watch from a transport: provide `CurrentInvocation` on the whole stream (`Stream.provideService`), not on the effect that builds it; the kernel reads it when the stream starts.

## Design

1. **Storage.** `setup` takes `SqlClient` and runs `migrate({ plugin: 'threads' })` from `@maocode/storage-sqlite`, so the same plugin runs on Node, Bun and Durable Objects. Tables: `threads`, `messages (thread_id, seq)` primary key. Message parts and participant refs are JSON columns, decoded with their Schemas on read.
2. **Seq.** `INSERT … SELECT COALESCE(MAX(seq), 0) + 1 … RETURNING` assigns the per-thread seq in the insert itself, so two writers, even on two connections, never share one.
3. **Live updates.** One in-process `PubSub` for threads and one for messages per database (keyed by the `SqlClient` instance, which the entry point provides once for every generation). Mutations publish after commit, under one write permit, so the feed carries each thread's messages in seq order. Subscriptions opened before a kernel reload keep receiving deltas published after it (tested). **Fan-out across processes is not this plugin's job**: it needs the transport/federation layer.
4. **Resume contract of `messages.watch`.** Subscribe to the feed, then read the snapshot (messages after `cursor`); deltas with `seq ≤` the snapshot cursor are dropped. A delta whose seq jumps (a message written by another connection or process, which this process never published) first reads the missing range from the database, so deltas stay contiguous. Reconnecting with the last received `cursor` therefore yields every message exactly once (tested with 20 concurrent sends racing the reconnect, and with a writer on a second connection).
5. **`onGenerationChange`.** `messages.watch` is `keep`: the kernel's `restart` would resubscribe with the original cursor and re-send messages. `threads.watch` is `restart`: its snapshot replaces the client's list, so re-sending is harmless and new contributions apply at once.
6. **Parts.** `MessagePart` is a tagged union: `Text`, `ToolCall`, `ToolResult`, `AttachmentRef` (a URI, never the bytes), and `Extension { kind, data }` for kinds the contract does not know yet, so a plugin can add a part kind without forking the contract.
7. **Presence.** One XState v6 actor per watched thread, driven by `messages.watch` subscriptions (a watch registers when it starts and leaves when its stream ends). `attended` means at least one **human** watches; an agent watching its own thread leaves it `unattended`, the state a run must survive. Changed from the PoC, which counted any connection.
8. **Redaction.** `agentRedactionPlugin` is a `finalize` in the `policy` band matched on `participant: 'agent'`, applied to `messages.watch` (snapshot and every delta, through one projection) and `messages.list`. It redacts text and every string inside tool inputs, tool outputs and extension data; storage keeps the original. `explain` shows it applied for agents and skipped (`participant kind human`) for humans. Patterns and replacement are options.
9. **Outputs use `null`, not missing keys**, for absent values (`project`, `archivedAt`, `onBehalfOf`, `installation`, `next`), so a value read back from SQLite equals the one a mutation returned.
10. Archived threads are read-only: `messages.send` and `threads.rename` fail with `ThreadArchived` and a hint to unarchive.

## Tests

`pnpm exec vitest run plugins/threads`: 15 in-process tests, each on a fresh temp SQLite file: CRUD, invalid input, archive reversibility, `threads.watch`, durability across kernels, spoofed provenance ignored, parts round-trip, cursor pagination both ways, watch snapshot + delta, resume without duplicates under concurrency, gap fill from a second connection, presence, watch across reload, agent redaction and its `explain`.

## Open

1. Cross-process live fan-out: another process's writes reach a local watcher only at the next local delta (gap fill). Live delivery needs the transport/federation layer to publish into the feed.
2. Hot-reloading this plugin's **code** creates a new module and a new feed; watches opened on the old code stop receiving deltas. A kernel `restart` that resumes from the last delivered cursor (see below) would let `messages.watch` use `restart`.
3. The `messages.watch` snapshot returns every message after `cursor`; for long threads, page with `messages.list` (`order: 'desc'`) and watch from the newest seq.
4. No per-thread authorization: any participant can read and post any thread (PoC limitation, belongs to federation/policy plugins as `admit` contributions).
5. Unbounded feeds: a slow subscriber buffers in memory (no backpressure policy yet).
6. Correlation ids come from the invocation; the transport decides whether a client may choose its own.
7. No message edit/delete; no `role` field (derive it from the author kind and parts until the agent loop needs one).
8. Presence is per process and counts `messages.watch` subscriptions only.

## Kernel changes wanted

1. Subscription resume token: let a `subscription` declare its cursor so `onGenerationChange: 'restart'` resumes from the last delivered element instead of the original input.
2. First-class `{ snapshot, delta }` projection for subscription decorators, so a finalizer like the redaction cannot forget one side.
