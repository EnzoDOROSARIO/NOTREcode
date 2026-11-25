# @maocode/events-bus

Bounded live-update fan-out with pluggable backends (plan 14 gaps P-2 and P-4). `threads.watch`, `messages.watch`,
`inbox.watch` and `agent.events` publish and subscribe through it, so the same watches work in one process, across
several processes on one home, and (with a transport) across installations.

## What it provides

| Export                                                 | What                                                                                                                                                                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EventBus` (`Context.Service`)                         | `publish(topic, value)` (never fails), `subscribe(topic)` (scoped; starts at the current head), `backend`                                                                                                                       |
| `EventTopic.make({ name, schema })`                    | A named, typed feed; the schema encodes values for transports that cross a process boundary                                                                                                                                     |
| `Delivery<A>`, `BusLagged`                             | `Event { offset, value }` or `Lagged { missedFrom, resumeCursor }`                                                                                                                                                              |
| `EventBuses.inProcess / layerInProcess`                | Per-topic bounded logs in this process: the backend of `:memory:` homes. The runtime defaults to `sqlite` on a file home; a profile picks another default with `eventsBackend` (`packages/runtime/test/events-backend.test.ts`) |
| `EventBuses.overTransport / layerTransport`            | Any `BusTransport`; one follower fiber per process reads records back into the topic logs                                                                                                                                       |
| `EventBuses.resolve(key?)`                             | The provided `EventBus`, else one in-process bus per key (plugins pass their `SqlClient`, so feeds outlive a plugin reload)                                                                                                     |
| `sqliteTransport`, `layerSqlite`                       | The append-only `bus_events` table: every process on one SQLite file appends and polls it with its own cursor                                                                                                                   |
| `memoryTransport`                                      | The reference `BusTransport`, shared in memory (several kernels in one process, tests)                                                                                                                                          |
| `EventBusSettings` (`./settings`), `layerFromSettings` | The installation config section and the layer the runtime builds from it                                                                                                                                                        |

No operations: the bus is a library the watches use, so there is nothing to expose on the channels.

## Configuration

Installation config (`<home>/config.json`, installation-only), section `events`:

| Field                                     | Default     | Meaning                                                                                                                                                       |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend`                                 | `sqlite`    | Every process on this home sees every change (a CLI sees what `mao serve` publishes); `in-process` keeps them local. A `:memory:` home is always `in-process` |
| `capacity`                                | 1024        | Events each topic keeps in memory for slow subscribers before they get `Lagged`                                                                               |
| `pollIntervalMs`                          | 100         | `sqlite`: how often another process's rows are looked for (local publishes reach local subscribers at once)                                                   |
| `pruneEveryMs`                            | 60 000      | `sqlite`: how often retention runs                                                                                                                            |
| `retention.maxRows`, `retention.maxAgeMs` | 10 000, 1 h | `sqlite`: `bus_events` keeps at most that many rows, none older                                                                                               |

The runtime builds the bus once per process (`packages/runtime/src/profiles.ts`), so watchers keep their feeds across
kernel generations.

## Design

1. **A log per topic, a cursor per subscriber.** Publishing appends to the topic's bounded log and pokes a sliding
   (capacity 1) signal. Each subscriber reads the log after its own cursor. No subscriber owns a queue, so memory is
   `capacity` entries per topic however many subscribers there are and however slow they are.
2. **Backpressure policy: lag, never block, never grow.** A subscriber whose cursor fell behind the evicted range gets
   one `Lagged { missedFrom, resumeCursor }` (offsets `missedFrom..resumeCursor` are gone for it) and continues with the
   retained events. The publisher is never slowed by a subscriber.
3. **The owning operation resumes from its store.** Bus offsets are not domain cursors: on `Lagged`, `messages.watch`
   reads the thread after its last delivered seq, `threads.watch` and `inbox.watch` send a fresh `Snapshot` (as after
   a restart), and `agent.events` forwards `Lagged` to the client (partial deltas are not stored; the completed steps
   are thread messages). No watcher loses a durable change.
4. **Cross-process through a transport, in one order.** Every subscriber of a topic in every process sees transport
   offset order. A new process starts at the transport head (no replay). Records of topics nobody subscribed to in
   this process are skipped.
5. **Local fast path.** A publish appends (`INSERT … RETURNING offset` for `sqlite`), ingests the records other
   processes appended between this process's cursor and that offset, then its own value, and moves the cursor to it,
   so local subscribers hold the event before `publish` returns, exactly as in process (a terminal prints text deltas
   and approvals before the run-status line that follows them). The follower reads after the same cursor, so it never
   re-reads a local publish; one permit serializes a publish's append-and-ingest with the follower's read-and-ingest,
   so no record is ingested twice. The common case (nobody else appended) costs one statement and no read. If the
   catch-up read fails, the publish leaves the cursor alone and the follower delivers the record.
6. **`BusTransport` is six members** (`name`, `head`, `append` returning the assigned offset, `readAfter`, `wait`, `prune`). `sqlite` implements them
   with a table and polling; `memory` with an array. A socket transport to a remote installation (over
   `@maocode/transport`) implements the same contract; it is not built yet (see below).
7. **Subscribe before the snapshot.** `subscribe` captures the head when it runs, so a watch that subscribes, then reads
   its snapshot, misses nothing committed after the read. Duplicates across the boundary are dropped by the operation
   (seq, cursor or idempotent upsert).

Adopt / port / build: **built**. Effect's `PubSub` has bounded strategies but no per-subscriber lag signal with a resume
offset; the log-plus-cursor shape follows Kafka consumer groups and tokio's `broadcast` (`RecvError::Lagged`).

## Tests

`pnpm exec vitest run plugins/events-bus` (in-process, temp SQLite files):

1. publish/subscribe order per topic; a subscriber only sees what came after it subscribed;
2. a slow subscriber past the capacity gets `Lagged 1..6`, then events 7–10; one that keeps up with capacity 2 never lags over 20 events;
3. two buses over one `memoryTransport` see each other's events and their own in one order;
4. two connections to one SQLite file see each other's events through `bus_events`;
5. a scripted turn (step, text deltas, approval, finish, with the status lines a terminal writes between them) reaches a
   local subscriber in the same order over `sqlite` as in process, with the follower parked (fails without the fast
   path: the pull waits for a follower that never reads);
6. a local publish first ingests what another connection appended before it (offsets 1, 2 from the other, 3 local;
   fails without the fast path);
7. two connections with live followers both see 1–6 in offset order, each exactly once (no follower re-read);
8. retention: `maxRows` 5 keeps offsets 16–20 of 20, `maxAgeMs` drops rows older than the cap (`TestClock`);
9. `resolve` shares one fallback bus per key and prefers a provided `EventBus`.

`apps/cli/test/chat.test.ts`, `w2.test.ts` and `headless.test.ts` run under the runtime's `sqlite` default; three of
them fail with the bus before the fast path (deltas and approvals arrive after the run-status lines).
`apps/cli/test/events-cross-process.system.test.ts` runs `mao serve`, `mao threads send` and `mao threads tail` as
separate OS processes on one home: each side's post reaches the other's watch live (times out with `in-process`).

## Benchmark

`node plugins/events-bus/bench/publish.ts`: one text delta from `publish` to a subscriber holding it, 5 000 events in
batches of 100 (Apple M4, Node 24.11.1, two runs): in-process 2 µs; `sqlite` same process (fast path) 61–64 µs;
`sqlite` to another connection on the file (follower, 5 ms poll) 73–75 µs. A turn streaming a few hundred deltas pays
a few tens of milliseconds over `sqlite`, against seconds of model time.

Consumers prove the end-to-end claims: `plugins/agent-loop/test/cross-process.test.ts` (two runtimes on one home with
`events.backend: sqlite` see each other's messages, agent events and inbox rows; fails with `in-process`),
`plugins/threads/test/lag.test.ts` and `plugins/inbox/test/lag.test.ts` (a watcher lagging past capacity 3 resumes
without loss; each fails when the lag branch is removed).

## Not built

1. **Socket transport for remote installations.** The contract is ready (`BusTransport`); the implementation over
   `@maocode/transport` (server push for `wait`, `readAfter` as a stream call) and its authorization are open.
2. **Durable resume across reconnects by bus offset.** A reconnecting client resumes through the operation's own
   resume contract (seq, inbox cursor); `agent.events` has no resume cursor, so deltas missed while disconnected are gone.
