# Thread open: a bounded first page and one shared stream encoding

> Status (2026-11-29): **Landed**. Tracker row G8, critique perf C1/C2. Numbers: `bench/thread-open/README.md`.

## The problem, measured

`plugins/threads/src/portable.ts` serves `messages.watch` by reading **every** message after the cursor into one
`Snapshot` element. The transport puts one element in one WebSocket frame, so opening a 2 000-message thread sends
7 844 277 bytes in a single frame, and the web view then keeps all of it in `Model.messages` while drawing the last 80
rows (`timeline.ts` `windowItems`). The CLI already pages with `messages.list`; the web does not.

Two codecs read the same stream element. `packages/kernel/src/boundary.ts` encodes each element with a codec built by
`Schema.toCodecJson` **per element**, then `packages/transport/src/protocol.ts` `Cursor.ofElement` **decodes that same
element again** (a second codec, another full parse) only to read its resume cursor. On the open's snapshot that second
decode alone costs 10–15 ms — as much as the client's own decode of the whole page. The CLI, the web and `packages/replay` each
build their own copies of the same codecs for the same operations.

## Shape of the fix

### 1. The page (contract)

`messages.watch` gains one optional input, `tail` (1…5000). Omitted, the operation behaves exactly as today: every
message after `cursor`, one `Snapshot`. That is what an older client asks for, so nothing breaks.

With `tail`, the snapshot carries the newest `tail` messages after `cursor`, seq ascending, and
`Snapshot.earlier: Seq | null` — the seq to page backwards from. Both new fields are `optionalKey`, so an old client
decodes a new server's frames and a new client decodes an old server's.

- Ordering is `seq`, which is monotonic per thread (`store.ts` `listMessages`); the page is read `desc` and reversed, so
  the read is one indexed range scan and the ordering is stable under concurrent appends: a message committed during
  the read has a higher seq, so it lands in the live deltas, never in the past page.
- One extra row (`tail + 1`) tells us whether anything older exists without a `COUNT`; it is the row below the page, so
  `earlier` is exact.
- Paging backwards is `messages.list({ thread, order: 'desc', cursor: earlier, limit })` — the operation that already
  exists, already tested, and already used by the CLI. No new operation, no new storage read.

What stays eager: the newest page, in the same `Snapshot` frame every consumer already handles. What streams: each new
message as a `Delta`, unchanged. What is dropped from the open: everything older than `tail`, which is exactly what the
view never draws until someone asks.

### 2. One encoding (codec)

`packages/kernel/src/codecs.ts` owns one JSON codec per Schema, memoized in a `WeakMap` keyed by the Schema
(`Codecs.json`). An operation's `input`, `output` and `error` are module-level values, so the kernel boundary, the
transport server, the transport client, `packages/transport/src/protocol.ts` and `packages/replay/src/scheduler.ts` all
decode and encode through the same codec object. One Schema, one compiled codec per operation, shared by CLI, web and
transport.

The second codec goes away with it. `Kernel.streamEncodedElements` returns `{ output, cursor }` per element and takes the
cursor from the **typed** value before encoding (`resume.cursor`), so the transport no longer decodes an element it just
encoded. `Cursor.ofElement` — the function that decoded each element a second time — is deleted; `Cursor.ofField` stays
for the older shape, an operation whose output carries its own `cursor` field and declares no `resume` contract.
`streamEncoded` keeps its shape for every existing caller (`sdk/local.ts`, `runtime/profiles.ts`, the SDK's
`streamEncoded`), now defined as that stream mapped to `.output`.

### 3. One run per stream (fanout)

N clients watching one live stream each encoded and produced it for themselves, so every extra watcher cost CPU per
chunk. `packages/transport/src/stream-hub.ts` keys a hub per read — operation, resumed input, caller, scope, owner flag
and grant — and runs one encoded source per key, while `serveConnection` still authorizes each subscriber before it
attaches. An element's JSON is made once per element (`SharedElement.encoded`) and every subscriber's frame reuses those
bytes; only the id and the cursor are each subscriber's own.

Only `fanout: true` shares a run. A subscriber that attaches mid-run starts on the next element, so a stream whose first
element is a snapshot of what the subscriber must show would lose it: `agent.events` is progress only and opts in, and
every other operation keeps a source of its own. A legacy client, which cannot resume a dropped stream, also keeps its
own source and its own backpressure.

A consumer the hub has to drop is failed with `StreamConsumerLagged`, carrying the cursor the connection last sent it
(`Ref.set(delivered, …)` in `element`), which the server maps to `Lagged { cursor }` so the client resubscribes from
there; a consumer that received nothing gets a `Failure` with a hint instead. With the flow buffer and the hub buffer
the same size, the flow gate fills first in practice, so that hub path is defensive: it is correct, and no test drives
it as a branch.

## Compatibility

| Reader | Server today | Server with this change |
| ------ | ------------ | ----------------------- |
| old client, no `tail` | all messages | all messages (default unchanged) |
| new client, `tail: 80` | unknown key ignored → all messages, no `earlier` (draws the last 80 rows as today) | 80 messages + `earlier` |
| new client, no `tail` | all messages | all messages |

`Schema` decode ignores an unknown key by default (no `onExcessProperty`), which is what makes the first row work. Both new
fields are `optionalKey`, so an old client decodes a new server's frames and a new client decodes an old server's.

A replay asks for exactly what its recording asked for: the web view sends `tail` on a live open and the plain `{ thread }`
under playback, so an archive recorded before paging stays replayable byte for byte and a new one records `tail` in its
projected input. The TUI asks for `tail: 80` (its `olderPage`) and pages backwards the same way, so `messages.watch` and
`messages.list` gained their input fields in `tuiReplayProjectors`; `apps/tui/test/__replay__/tui-session.maoreplay` was
re-recorded from this build (`MAOCODE_REPLAY_FIXTURES=1`), which also refreshed the frames to the current TUI.

## Chunks (disjoint files)

1. `bench/thread-open/{open.ts,README.md}` — before/after numbers, named hardware.
2. `plans/work/thread-open-perf.md` — this file.
3. `packages/kernel/src/{codecs.ts,index.ts,boundary.ts,kernel.ts,kernel-service.ts}` — one codec per operation,
   `streamEncodedElements`.
4. `packages/transport/src/{server.ts,client.ts,protocol.ts}` and `packages/replay/src/scheduler.ts` — consume it.
5. `plugins/threads/src/{contracts.ts,portable.ts,store.ts}` — `tail`, `Snapshot.earlier`, and the newest-page read
   (`latestMessages`, because `messages.list`'s cursor is the far end of a page, not its start).
6. `apps/web/src/web/views/thread-view.ts` — open with `tail`, page earlier with `messages.list`.
7. Tests: `plugins/threads/test/open-page.test.ts` (new), `packages/kernel/test/{codecs.test.ts (new),boundary.test.ts}`,
   `apps/web/test/thread-view.test.ts`, `apps/tui/test/messages-older.test.ts`.
8. `packages/transport/src/{server.ts,stream-hub.ts (new)}` and `packages/kernel/src/operation.ts` — one run per
   stream for an operation that says `fanout: true`; `bench/steady-state/stream-fanout.ts` measures it.

## Proof

`plugins/threads/test/open-page.test.ts` — nine tests, each failing before the change:

1. A `tail: 20` open on a 200-message thread delivers 20 messages (181…200) in one `Snapshot`, cursor 200, `earlier` 181.
2. `earlier` walks the whole thread back through `messages.list`: ten pages of 20 join as 1…200 with no gap, no repeat,
   and the last page reports no page before it.
3. Paging while five messages are appended: the page below never repeats a seq of the page above, and the appends arrive
   as deltas after the page's cursor.
4. Replaying from the snapshot cursor yields exactly the sequence the live stream delivered.
5. No `tail`: every message, and `earlier` absent — the old shape.
6. A `tail` larger than the history is the whole thread with `earlier: null`; an empty thread answers `[]`, cursor 0,
   `earlier: null`; a `tail` above the ceiling is `InvalidInput`, never silently clamped.

`packages/kernel/test/boundary.test.ts`: a streamed element carries the cursor `resume.cursor` returns for its typed value,
and an operation with no contract reports none, so the transport falls back to the element's own field.
`packages/kernel/test/codecs.test.ts`: one codec object per Schema identity, two Schemas keep two, and two operations
declaring one Schema share it — the encoding the CLI, the web and the transport all read through.
`apps/web/test/thread-view.test.ts`: a bounded snapshot sets `earlier`, a delta keeps it, an unbounded snapshot clears it,
"Show earlier messages" reads one page at a time (`LoadEarlier { threadId, cursor }`) once the rows it holds are drawn,
and the page it reads merges below the loaded ones in seq order.

No wall-clock assertion anywhere: the numbers live in `bench/thread-open/`.
