# @maocode/events-bus

Bounded live-update fan-out with pluggable backends (plan 14 gaps P-2 and P-4). `threads.watch`, `messages.watch`,
`inbox.watch` and `agent.events` publish and subscribe through it, so the same watches work in one process, across
several processes on one home, and (with a transport) across installations.

## What it provides

| Export                                                 | What                                                                                                                        |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `EventBus` (`Context.Service`)                         | `publish(topic, value)` (never fails), `subscribe(topic)` (scoped; starts at the current head), `backend`                   |
| `EventTopic.make({ name, schema })`                    | A named, typed feed; the schema encodes values for transports that cross a process boundary                                 |
| `Delivery<A>`, `BusLagged`                             | `Event { offset, value }` or `Lagged { missedFrom, resumeCursor }`                                                          |
| `EventBuses.inProcess / layerInProcess`                | The runtime's default backend: per-topic bounded logs in this process. A profile picks another default with `eventsBackend` (`:memory:` stays in-process; `packages/runtime/test/events-backend.test.ts`); the CLI keeps in-process until local events skip the transport (plans/17 EB3) |
| `EventBuses.overTransport / layerTransport`            | Any `BusTransport`; one follower fiber per process reads records back into the topic logs                                   |
| `EventBuses.resolve(key?)`                             | The provided `EventBus`, else one in-process bus per key (plugins pass their `SqlClient`, so feeds outlive a plugin reload) |
| `sqliteTransport`, `layerSqlite`                       | The append-only `bus_events` table: every process on one SQLite file appends and polls it with its own cursor               |
| `memoryTransport`                                      | The reference `BusTransport`, shared in memory (several kernels in one process, tests)                                      |
| `EventBusSettings` (`./settings`), `layerFromSettings` | The installation config section and the layer the runtime builds from it                                                    |

No operations: the bus is a library the watches use, so there is nothing to expose on the channels.

## Configuration

Installation config (`<home>/config.json`, installation-only), section `events`:

| Field                                     | Default      | Meaning                                                                                             |
| ----------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------- |
| `backend`                                 | `in-process` | `sqlite`: every process on this home sees every change (a CLI sees what `mao serve` publishes)      |
| `capacity`                                | 1024         | Events each topic keeps in memory for slow subscribers before they get `Lagged`                     |
| `pollIntervalMs`                          | 100          | `sqlite`: how often another process's rows are looked for (a local append wakes the reader at once) |
| `pruneEveryMs`                            | 60 000       | `sqlite`: how often retention runs                                                                  |
| `retention.maxRows`, `retention.maxAgeMs` | 10 000, 1 h  | `sqlite`: `bus_events` keeps at most that many rows, none older                                     |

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
4. **Cross-process through a transport, in one order.** With a transport, a local publish is delivered only through the
   transport, so every subscriber of a topic in every process sees the same order. A new process starts at the
   transport head (no replay). Records of topics nobody subscribed to in this process are skipped.
5. **`BusTransport` is six members** (`name`, `head`, `append`, `readAfter`, `wait`, `prune`). `sqlite` implements them
   with a table and polling; `memory` with an array. A socket transport to a remote installation (over
   `@maocode/transport`) implements the same contract; it is not built yet (see below).
6. **Subscribe before the snapshot.** `subscribe` captures the head when it runs, so a watch that subscribes, then reads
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
5. retention: `maxRows` 5 keeps offsets 16–20 of 20, `maxAgeMs` drops rows older than the cap (`TestClock`);
6. `resolve` shares one fallback bus per key and prefers a provided `EventBus`.

Consumers prove the end-to-end claims: `plugins/agent-loop/test/cross-process.test.ts` (two runtimes on one home with
`events.backend: sqlite` see each other's messages, agent events and inbox rows; fails with `in-process`),
`plugins/threads/test/lag.test.ts` and `plugins/inbox/test/lag.test.ts` (a watcher lagging past capacity 3 resumes
without loss; each fails when the lag branch is removed).

## Not built

1. **Socket transport for remote installations.** The contract is ready (`BusTransport`); the implementation over
   `@maocode/transport` (server push for `wait`, `readAfter` as a stream call) and its authorization are open.
2. **Durable resume across reconnects by bus offset.** A reconnecting client resumes through the operation's own
   resume contract (seq, inbox cursor); `agent.events` has no resume cursor, so deltas missed while disconnected are gone.
3. **Real processes.** The cross-process claim is tested with two runtimes in one process on one SQLite file, each with
   its own connection and bus (nothing shared in memory); a `mao serve` + `mao` CLI process pair is in
   [plans/17-verification-debt.md](../../plans/17-verification-debt.md).
