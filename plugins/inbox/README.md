# @maocode/inbox

Attention inbox and notifications: every run that needs a human, every mention, and every notification in one
per-participant queue, plus a delivery contribution point. Rows are derived from real run and message events through
`observe` contributions, so the inbox never polls.

Ported from the first milestone's gap rows M6–M8 / G19 ([plan 14](../../plans/14-gap-audit.md), [plan 11](../../plans/11-feature-gap.md)).

## What it provides

| Entry                      | Exports                                                                                                                                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@maocode/inbox`           | `inboxPlugin`, `makeInboxPlugin(options?)`, `desktopNotificationsPlugin(options?)`, `deliverDesktopNotification`, `parseMentions`, `resolveMentions`, every contract                                                                      |
| `@maocode/inbox/contracts` | Operation definitions, Schemas (`AttentionItem`, `InboxEvent`, `InboxCounts`, `AttentionKind`, `ItemStatus`, `NotificationSource`, `NotificationCategory`, `NotificationChannel`, `NotificationRoute`, `SoundName`), errors, `operations` |
| `@maocode/inbox/osc`       | `makeOscScanner`, `scanOsc`: the terminal notification escape parser (OSC 9, 99, 777) other plugins run over program output                                                                                                               |

Other plugins import `contracts` only; they never import the implementation. Delivery plugins observe
`notifications.deliver`; mention routing can reuse `parseMentions`/`resolveMentions`.

| Operation                  | Kind         | What                                                                                                                                     |
| -------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `inbox.list`               | query        | The calling participant's rows, "needs you" first then newest; `status: "unread"` (default) or `"all"`; optional `thread`; `limit` 1–200 |
| `inbox.watch`              | subscription | Snapshot of the current rows, then one `Upserted`/`Removed` per change; reconnect with the last `cursor`                                 |
| `inbox.markRead`           | mutation     | Mark rows read by id; an unknown id or another participant's id fails with `InboxItemNotFound` and changes nothing                       |
| `inbox.markAllRead`        | mutation     | Mark every unread row read, or only one thread's                                                                                         |
| `inbox.counts`             | query        | `{ unread, needsYou, byKind }` for the calling participant                                                                               |
| `notifications.send`       | mutation     | Record `{ participant, title, body, url?, thread?, source? }` in a participant's inbox and hand it to delivery plugins                   |
| `notifications.terminal`   | mutation     | `{ source, thread?, participant?, notifications }`: what a program asked for with OSC 9/99/777, for the human behind the call            |
| `notifications.deliver`    | mutation     | Internal delivery point: `{ item, notify, route }`; delivery plugins contribute an `observe` tap on its `Succeeded` event                |
| `notifications.categories` | query        | The effective categories in match order: kinds, sources, channels and sound (see [Categories](#categories))                              |
| `notifications.route`      | query        | `{ kind, source? }` → the `{ category, channels, sound }` a row of that kind and source would take                                       |

### Attention rows

One row is one ask for one recipient. `kind` (and its `needsYou` flag) says what it is:

| Derived from                                        | Kind            | Needs you | Recipients                                                              |
| --------------------------------------------------- | --------------- | --------- | ----------------------------------------------------------------------- |
| a run parks on an approval (`runs.start/approve/…`) | `needsApproval` | yes       | the human behind the caller and the thread's human creator              |
| a run fails                                         | `failed`        | yes       | the human behind the caller and the thread's human creator              |
| a run completes in a thread a human created         | `finished`      | no        | the thread's human creator (external delivery skipped while they watch) |
| `messages.send` with `@id` or `@name` in the text   | `mentioned`     | yes       | the mentioned participant (human or agent), never the author            |
| `notifications.send`                                | `notification`  | no        | the participant the notification names                                  |

A run keeps one row per recipient: the row follows the run's state (`needsApproval` → `finished`) instead of piling up,
and leaving those states (cancel, pause, resume, a new start) removes it. Re-observing the same ask does not resurrect a
read row; a different approval reason does re-open it.

### Categories

Categories are data: an ordered list where the first match wins, each naming the channels a matching row reaches
(`desktop`, `push`, `inApp`) and the OS sound it plays (`null` = silent). The six defaults:

| Id             | Matches                                             | Channels                   | Sound     |
| -------------- | --------------------------------------------------- | -------------------------- | --------- |
| `approval`     | `needsApproval`                                     | `desktop`, `push`, `inApp` | `Glass`   |
| `failure`      | `failed`                                            | `desktop`, `push`, `inApp` | `Basso`   |
| `mention`      | `mentioned`                                         | `desktop`, `push`, `inApp` | `Ping`    |
| `finished`     | `finished`                                          | `desktop`, `inApp`         | (silent)  |
| `terminal`     | `notification` from a `process`, `shell` or `agent` | `desktop`, `inApp`         | (silent)  |
| `notification` | any other `notification`                            | `desktop`, `push`, `inApp` | `default` |

Configure them with `inbox.categories` (installation, project or thread scope). Config entries come first, so a
narrower rule wins over the default it overlaps; an entry whose `id` matches a default replaces that default rather than
adding a second copy:

```sh
mao config set inbox.categories '[{"id":"quiet-shell","title":"Quiet shells","kinds":["notification"],"sources":["shell"],"channels":["inApp"],"sound":null}]'
```

What a route means:

1. **The row is always recorded.** History is not a channel; `inbox.list { status: "all" }` keeps every row.
2. **`inApp` absent** records the row with `status: "read"`, so it never counts in the badge or the unread list.
3. **`desktop` absent** skips the OS popup; **`push` absent** skips Web Push (the channel a `web-push` subscription
   tap provides).
4. **`sound: null`** passes no `sound name` to `osascript`; a push payload sends `silent: true`. Browsers cannot pick a
   push sound, so it honors silent vs default only.
5. **Nothing matches** routes to `other`: in-app only, silent, so a new kind never disappears.

The routes are visible without guessing: `notifications.categories` lists them (CLI/MCP render one line per category) and
`notifications.route` answers what one kind and source would take. `makeInboxPlugin({ categories })` takes the same list
in code; `desktopNotificationsPlugin({ kinds })` stays the narrower opt-out on top of the desktop channel.

## Use

```ts
import { CurrentInvocation, type Invocation, makeKernel, withInvocation } from '@maocode/kernel'
import { runsPlugin } from '@maocode/runs'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { inboxCounts, inboxList, inboxMarkAllRead, inboxPlugin, inboxWatch, notificationsSend } from '@maocode/inbox'
import { Effect, Stream } from 'effect'

// The inbox observes `runs.*` and `messages.send`, so both plugins must be in the same generation.
const program = Effect.gen(function* () {
  const kernel = yield* makeKernel([threadsPlugin, runsPlugin(), inboxPlugin])
  const invocation: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'local' }
  const call = <A, E>(effect: Effect.Effect<A, E>) => effect.pipe(withInvocation(invocation))

  const { items } = yield* call(kernel.invoke(inboxList, {}))
  const { unread, needsYou } = yield* call(kernel.invoke(inboxCounts, {}))
  yield* call(kernel.invoke(inboxMarkAllRead, {}))

  yield* call(kernel.invoke(notificationsSend, { participant: { id: 'alice', kind: 'human', installation: null }, title: 'Build done', body: 'All green' }))

  // A transport provides CurrentInvocation on the whole stream, not just on the effect that builds it.
  const stream = kernel.stream(inboxWatch, {}).pipe(Stream.provideService(CurrentInvocation, invocation))
}).pipe(Effect.provide(node({ filename: 'mao.db' })), Effect.scoped)
```

### Watchers and resume

`inbox.watch` declares `resume: { cursor, from }` and `onGenerationChange: 'restart'`: a dropped socket or a plugin
reload resumes from the last delivered `cursor`, and the first element is always a snapshot of the current rows. The
snapshot replaces state, so nothing committed while disconnected is lost; deltas after the snapshot's cursor are new.
`after` is also accepted directly for a client that stores the cursor itself.

### Mentions

```ts
import { parseMentions, resolveMentions } from '@maocode/inbox'

parseMentions('hey @alice, ping @Claude.') // ['alice', 'Claude']
resolveMentions({ text: '@Claude', candidates: [{ id: 'claude', kind: 'agent', name: 'Claude' }] }) // [{ id: 'claude', … }]
```

A mention must start a word (`bob@example.com` is not one), matches a candidate id exactly or a display name
case-insensitively, and an unknown token is ignored. Inside the plugin the candidates are the thread's creator, the
authors of its last 100 messages, its current watchers, and `makeInboxPlugin({ directory })` entries, so an agent can be
mentioned by name before it posts.

### Terminal notifications (OSC 9 / 99 / 777)

Programs ask for attention with terminal escapes (cmux CM1): `ESC ] 9 ; body BEL` (iTerm2), `ESC ] 777 ; notify ; title ; body
ST` (urxvt, Ghostty) and `ESC ] 99 ; i=id:d=0:p=title|body:e=1 ; payload ST` (kitty, chunked and base64). `@maocode/inbox/osc`
parses them incrementally (a sequence split across chunks, even one byte at a time, is held until its terminator), strips
them from the text and returns the notifications; every other escape (window titles, hyperlinks, colours, ConEmu
`9;4` progress) passes through. A sequence over 8 KiB is passed through as text.

The plugins that read program output run it: `processes` (logs and follow, plus a background scan that notifies the
participant who started the process), `tools-core` (`shell.run` stdout and stderr) and `agent-runtimes` (an external
agent CLI's stdout and stderr). Each calls `notifications.terminal` with its source (`process`/name, `shell`/command,
`agent`/agent id) and the thread; the row is a `notification` with `source` set, so a UI can badge the thread or the
process. The recipient is `participant`, else the human behind the call (an agent's `onBehalfOf`); a call with neither
records nothing. `makeInboxPlugin({ terminalNotifications: false })` (`plugins.builtin.inbox.config.terminalNotifications`)
records nothing; the escapes are still stripped from what is displayed.

### Desktop notifications (macOS, off by default)

```ts
import { desktopNotificationsPlugin } from '@maocode/inbox'

makeKernel([threadsPlugin, runsPlugin(), inboxPlugin, desktopNotificationsPlugin({ enabled: true })])
```

It observes `notifications.deliver` and runs `osascript -e 'display notification "…" with title "…"'` for human
recipients whose route includes the `desktop` channel. `enabled: false` (the default) contributes nothing; `command`
points at another executable (the system test uses a shell script), and `kinds` narrows which kinds pop up. The item's
category picks the sound: a non-null `sound` appends `sound name "Glass"`, `null` shows the popup silently.
`deliverDesktopNotification({ command })(item, sound)` is the delivery function on its own. AppleScript strings are
escaped and folded to one line; the command is spawned without a shell, so message text cannot become shell syntax.

A failed popup only logs a warning with a recovery hint: the item is already recorded, so nothing is lost.

## Requirements

1. **Load `threads` and `runs` in the same generation.** `observe` contributions must name operations that exist in the
   generation, so `inbox` (which extends `runs.*` and `messages.send`) is rejected without them. That is deliberate: the
   inbox has nothing to derive attention from without runs and threads.
2. Provide one `SqlClient` for the kernel's lifetime (as every storage plugin expects). The change feed is keyed by that
   client, so reloading the inbox keeps open watches alive.

## Design

1. **Derivation, not polling.** `observe` taps on `runs.start`, `runs.resume`, `runs.retry`, `runs.approve`, `runs.reject`,
   `runs.pause`, `runs.cancel`, `runs.recover` reconcile the run's rows from the returned `RunSummary`; a tap on
   `messages.send` resolves mentions. Nothing reads run state on a timer, and the observed operation's result never
   depends on the inbox.
2. **Per participant and per thread.** Rows carry the recipient and the thread, and a unique `(recipient, dedupeKey)`
   makes derivation idempotent: `run:<participant>:<runId>` for a run (one row that follows its state),
   `mention:<participant>:<messageId>` for a mention, a fresh key per `notifications.send`.
3. **Ordering is one indexed column.** `needs_you DESC, created_at DESC, id DESC`, with `needs_you` precomputed from the
   kind at write time, so `inbox.list` and `inbox.watch` never sort in memory and the id tie-break is stable.
4. **One change cursor.** A one-row `inbox_state.seq` allocates a monotonic cursor per change in the same transaction as
   the row write. A snapshot reads the cursor and the rows in one transaction, so a watcher drops exactly the changes the
   snapshot already reflects. Writes go through a per-database semaphore, so published cursors stay in commit order.
5. **One row per run, not per state.** An approval that completes becomes a finished row for the same id and keeps its
   `createdAt`; a cancel removes it. A read row stays read when the same ask is observed again, but a new approval reason
   re-opens it.
6. **Presence-aware delivery, not presence-aware recording.** When a `finished` run's creator currently watches the thread
   (`presence.get`), the row is still recorded for the activity history but `notifications.deliver` is called with
   `notify: false`, so a desktop popup stays quiet while the person is looking at the thread.
7. **Delivery is a contribution point, off the result path.** `notifications.send` records first, then invokes
   `notifications.deliver` with the route its category chose; plugins contribute `observe` taps there. Delivery is best
   effort and isolated (a failed delivery never fails the send), and `notify: false` asks channels to stay quiet. The
   default implementation only echoes the item. A route decides whether a tap runs at all (`desktop` absent skips the
   popup) and what sound it plays; the inbox writes the row itself, so no channel can lose one.
8. **Mentions resolve against real participants.** A thread's creator, its recent authors, its watchers and the configured
   directory are candidates; matching is by id or display name, and the author is never notified of their own mention.
9. **Presence and thread lookups never break the inbox.** A missing thread or an unavailable `presence.get` is logged at
   debug level and treated as "no thread"/"nobody watching".
10. **Outputs use `null`, not missing keys**, for absent values (`thread`, `runId`, `url`), so a row read back equals the
    one a mutation returned.

## Migrations

Each id is applied once and recorded in `_migrations`; never rename or edit one.

| Id                 | What it does                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| `001-inbox-items`  | `inbox_items` with its four indexes, and `inbox_state` holding the monotonic change cursor        |
| `002-inbox-source` | `inbox_items.source`: JSON `{ kind, id }` of what produced a notification (null for earlier rows) |

## Tests

`pnpm exec vitest run plugins/inbox`: 30 tests.

1. Mention parsing and resolution: ids and names, case, punctuation, emails, unicode, unknown tokens.
2. Approval park → a `needsApproval` row for the thread's human creator, readable through list/counts and delivered to
   the participant only; approving turns the same row into `finished` and drops `needsYou` to 0.
3. A failed run creates a `failed` row whose body is the run's reason; cancelling a parked run removes its row.
4. A message mentioning `@bob` and `@Claude` creates one `mentioned` row per recipient (a known author and a directory
   name), never for the author or the other participants.
5. `markRead`/`markAllRead` move rows to read (an unread-only watch sees a `Removed`), marking twice is a no-op, and
   marking another participant's row fails with `InboxItemNotFound`.
6. Ordering: needs-you first, then newest (driven with `TestClock`); counts reports every kind.
7. `inbox.watch` resume: the cursor contract is declared on the operation, a later cursor snapshots the current state,
   subsequent deltas are new, and a kernel reload restarts the stream from the cursor with a fresh snapshot.
8. Delivery: every recorded row reaches the contribution point; a finished row for a participant watching the thread is
   delivered with `notify: false` but still recorded.
9. Desktop (system test): the configured command receives one `-e` program with escaped, single-line text; a routed sound
   becomes one `sound name "Glass"` and a silent category passes none; the plugin is absent from the plan unless enabled.
10. Categories (`test/categories.test.ts`, pure functions): the default routes (kind, source-specific, catch-all), an entry
    with a default id replacing it (six categories, override first), a configured narrower entry winning over `terminal`,
    and nothing matching → `other`.
11. A configured category with no `inApp` channel still records the row, read and out of the badge, and the delivery tap
    receives the route the category names (so external channels can honor it).
12. `notifications.categories` and `notifications.route` answer through the kernel: the configured entry is first and the
    defaults follow, and a route the configured entry does not cover still falls to its default.
13. `test/osc.test.ts`: OSC 9/777/99 parsed and stripped; other OSC sequences, ConEmu progress and colours untouched; a
    sequence written one byte at a time; an unterminated one held, then flushed as text; kitty chunks by id with base64;
    a runaway sequence passed through. `notifications.terminal` records rows with source and thread for the human behind
    an agent, nobody for an agent alone, and nothing when `terminalNotifications` is off.

## Open

1. **Web push, mobile push and email are not implemented.** The delivery point is built for them (one tap per channel,
   and the `push` channel is already routed); the Open item is a channel plugin plus credentials, which belong to a
   transport/secret plugin.
2. **Cross-process fan-out needs `events.backend: sqlite`.** Changes go through the `inbox.changes` topic of the
   [`EventBus`](../events-bus/README.md); with the default in-process bus a watcher only receives its own process's
   changes (a reconnect snapshots the database, so nothing is lost). A watcher that lags past the bus capacity gets a
   fresh `Snapshot` (`test/lag.test.ts`).
3. **Agent wake-up.** A mention creates the row; waking an agent on it is a trigger (`@maocode/triggers`), e.g.
   `mao wake <thread> on thread <thread> --match '@reviewer'` or a `thread` source with `mention: 'reviewer'`.
4. **Snooze, dismiss, per-thread unread markers and an activity history view** are not operations yet. `status: "read"` is
   the whole read model, and rows are retained forever (`inbox_items` grows with activity).
5. **Mentions resolve against the last 100 messages** plus the directory, watchers and the creator. A participant who
   posted earlier and is not in the directory cannot be mentioned by name; raise the window or wire a participant
   directory operation when a real thread needs it.
6. **Mention tokens are letters, digits and `._-`.** Ids containing other punctuation (a `did:key`, for example) must be
   matched through a display name in the directory.
7. **Run state changes made in another process are not observed** (the derivation is an in-process `observe` tap). A run
   approved from a second process updates its rows only when that process's inbox observes it.
8. **Presence is per process** and only counts open message subscriptions, so the "watching" check is best effort.
9. **No delivery retries or queue.** A failed desktop popup is a logged warning; there is no outbox, and delivery order is
   best effort because observe taps are detached.
10. **Desktop notifications are macOS-only** (`osascript`). Other platforms need another `command`; there is no Linux
    `notify-send` or Windows path shipped here.
11. **No per-thread authorization.** Any participant can list their own inbox only, but a plugin that records rows can name
    any recipient; visibility rules belong to the policy/federation layer.
12. **The 500-character mention body and 200-character titles are clipped**; a reader needing the whole message opens the
    thread by `thread` id.
13. **In-app sound playback is deferred.** The route carries `sound` for every channel, but playing it inside the web UI
    needs a stream-capable UI module API (the UI plugins have no stream API today); only the desktop tap uses it so far.

## Kernel changes wanted

1. **Optional observe targets.** A contribution that targets an operation another plugin may not load rejects the whole
   generation. An `observe`/`admit` variant declaring "apply only if this operation exists" would let a cross-cutting
   plugin (inbox, notifications, tracing filters) load without forcing its subjects.
2. **Observer completion.** `observe` taps are detached, which is right for hot-path isolation but makes delivery and
   tests non-deterministic. A way to drain observers (or a "synchronous observe" phase for after-commit effects that must
   finish before a test/transport acknowledges) would remove the need to synchronize through the change feed.
