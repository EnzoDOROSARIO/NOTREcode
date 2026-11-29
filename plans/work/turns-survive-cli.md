# A turn survives CLI exit, and a second client attaches to it

Tracker row G3. Owner ask: a turn must keep going when the CLI that started it exits, and a client must be able to
attach to a turn already running and stream it from where it left off, with no duplicate and no lost events.

## Status (2026-11-29, landed)

| Chunk                                          | Where                                                                | Proof                                                           |
| ---------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------- |
| Bus resume (`subscribe(topic, { after })`)      | `plugins/events-bus/src/bus.ts`                                      | `test/bus.test.ts`: in-process, second SQLite connection, pruned |
| `agent.events` `after` + `Delivery.cursor`      | `plugins/agent-loop/src/{contracts,plugin}.ts`                       | `test/attach.test.ts` (two clients, resume mid-turn)             |
| Clients read `delivery.event`                   | cli, tui, web views, sdk, acp, agent-mail, verification              | typecheck; `apps/web/test/replay-transport.test.ts`              |
| A killed driver, a fresh process                | `plugins/agent-loop/test/attach.system.test.ts` + `attach-worker.ts` | SIGKILL mid-turn, then replay from 0 and from a middle cursor     |
| `turns.attach` and `mao chat --follow`/`--after` | `apps/cli/src/{turn,commands/chat,runtime,cli}.ts`                   | `apps/cli/test/attach.system.test.ts` (two real `mao` processes) |
| Cross-process resume over the transport         | `verification/src/checks/agent-events.ts`                            | `verify:periodic --only agents/remote-events`                    |
| Remote and multiplayer follow                   | no change needed: the server, the transport and the bus carry it     | `apps/cli/test/remote-chat.test.ts` (two participants, one serve) |

**Answer to the remote/multiplayer question (2026-11-29): it already works, nothing to fix.** One `mao serve` with a
scripted model, a turn started by participant `me` over `--remote-url`, and a second participant `bea` — her own
`server.tokens` entry, her own home — attaching with `--follow --after 0` from another installation: she replays the
running turn's prefix exactly once, streams the tail live when the turn moves, and exits printing the cursor to resume
from. A second turn, and `--follow --after <that cursor>`, replays only what the cursor missed and nothing before it.
The test first proves she is another participant (`participants.get` answers `bea` from her credential and `me` from
the driver's), then the line counts, the order and both cursors.

One finding worth keeping: `mao web login` + `mao servers add --code` (the pairing path) is **not** a second participant.
The session that path redeems speaks for the participant that minted the link — the owner — so a home paired that way
follows as the owner. A genuinely different person is another `server.tokens` entry with its own participant, which is
what the test uses. A relay device pairing is the third case and is not covered here.

Resume here: nothing open from this plan.

## What it does today (measured, 2026-11-29)

A turn already **is** a durable run: `agent.run` starts `runs.start { kind: 'agent.turn' }`, every step is a journaled
activity, and `runs.watch { after }` replays the journal from a cursor (`plans/05-execution-durability.md`).

1. **CLI killed mid-turn.** `mao -p` on a scratch home with a scripted model and a blocking `shell.run`, `SIGKILL` at
   12 s: `mao runs list` shows `running`, `mao runs timeline` ends at `activity step:1:tool:0:approved running`, and
   nothing else drives it. `mao runs resume <id>` then drove it to `completed`, skipping the committed model step and
   re-running the interrupted tool. Any full-profile boot (`mao`, `mao serve`) resumes it through `runs.recover`.
   So: **orphaned until something recovers it, recoverable, and no client can see what it already streamed.**
   Under `cli.sharedServer auto` (the default) the turn runs in the daemon and keeps running after the CLI exits.
2. **Second client attaching.** `mao serve`, `mao chat new … --remote-url`, then a transport client on the same home:
   `runs.watch { after: 0 }` replayed all 10 journal events (cursors 1..10) — the journal half already attaches. The
   progress half does not: `agent.events` subscribes at the bus head and every delivery carries no offset, so a client
   that attaches mid-turn gets nothing of what came before, and cannot name where it is. The events themselves are
   already durable: `bus_events` held the turn's `StepStarted`, `TextDelta`, `ToolCalled`, `StepFinished` and
   `ApprovalNeeded` rows at offsets 7, 8, 11, 12, 13, published before the second client connected.

The gap is therefore one hole, not a new store: **the durable progress log has no reader that starts at an offset.**

## The resume token

`cursor` is the `bus_events` offset a delivery came from (`plugins/events-bus`). It is already durable, global to the
home, ordered across every topic and every process, and shared by all clients. Two clients agree on it without a new
clock, table or protocol.

Two logs stay two cursors, and the plan says so rather than pretending otherwise:

| Log                   | Cursor                        | Holds                                                    |
| --------------------- | ----------------------------- | -------------------------------------------------------- |
| `bus_events` (events) | `cursor` on each delivery     | what the turn streamed: deltas, tool calls, approvals     |
| `run_events` (journal)| `RunEvent.cursor`             | what the turn did: lifecycle, activities, waits, children |

Neither log can drop or repeat an event when replayed from its own cursor. Replaying both replays the same events; the
merge order of the two sources is not itself journaled, so an attaching client may interleave a lifecycle line
differently than the original client did. That is the one ordering property this plan does not claim.

## Chunks (disjoint files)

1. **`plugins/events-bus` — a subscriber may start at an offset.** `EventBusShape.subscribe(topic, { after })`. In
   process: read the topic's local log from `after` (existing `Lagged` when it was evicted). Over a transport: read the
   transport's records after `after` for that topic, deliver them with their own offsets, then continue live from the
   last one — the transport pruned range becomes one `Lagged`. Files: `src/bus.ts`, `test/bus.test.ts`.
2. **`plugins/agent-loop` — `agent.events` gains `after` and `cursor`.** New delivery `Schema.TaggedStruct('Delivery',
   { cursor, event: AgentEvent })`; `AgentEventsOutput` becomes `Delivery | BusLagged`; `isAgentProgress` narrows to
   `Delivery`. Input `after` is the last cursor a client saw; omitted, it starts now (today's behaviour, unchanged for
   every existing caller). Files: `src/contracts.ts`, `src/plugin.ts`, `src/index.ts`, `test/attach.test.ts` (new).
3. **Clients consume the delivery.** `apps/cli/src/turn.ts`, `apps/tui/src/app/commands.ts`,
   `apps/web/src/web/views/thread-view.ts`, `packages/sdk/src/chat.ts`, `plugins/acp/src/prompt-turn.ts` take
   `delivery.event`; a subscription that passes `after` resumes exactly.
4. **Attach on a channel.** `apps/cli/src/turn.ts` gains `turns.attach(calls, { threadId, after })`, and `mao chat`
   gains `--attach` (no message: follow the turn already running on the thread from `--after`), printing each line's
   `cursor` so the next attach can name it. Files: `apps/cli/src/turn.ts`, `apps/cli/src/commands/chat.ts`,
   `apps/cli/test/attach.system.test.ts` (new).

## Who owns cancellation

Unchanged, and deliberately so. The **driver** owns the run: the process that holds the claim lease
(`runs-plugins`, `003-lease`), with `owner`/`lease_until` fencing an epoch. A client that attaches is a reader; its
`Ctrl-C` closes its stream and touches no run. Cancelling stays `agent.interrupt` / `runs.cancel`, which park or end
the run wherever it is driven, so a turn outlives every client that watches it.

## Proof

1. `plugins/events-bus/test/bus.test.ts`: publishing 1..6, subscribing `after: 3` yields 4, 5, 6 then 7 live, once each;
   a second SQLite connection subscribing after an offset it never saw gets the earlier records; a pruned range yields
   one `Lagged` and the retained ones.
2. `plugins/agent-loop/test/attach.test.ts`: a scripted turn parks on an approval; a second subscriber with
   `after: <first delivery cursor>` receives the deltas it missed exactly once, then the live ones, in order.
3. `apps/cli/test/attach.system.test.ts`: a real child `mao` killed mid-turn; a fresh process finds the run `running`,
   attaches `after: 0` and receives the events published by the dead process, then resumes it to `completed`.

Every timer is `TestClock`-driven or a Deferred/Queue signal; no wall-clock assertion.

## Open

1. `agent.events` `after` is a bus offset, so a client's cursor is only meaningful on the same home. An installation
   that prunes past it gets one `Lagged` and re-reads `messages.watch` for the completed steps; a client that wants the
   text it never got reads the thread.
2. Whether the CLI REPL should announce a turn left running on its thread at boot (today it silently stays `running`
   until `runs.recover` or `mao runs resume`). Cheaper: `mao runs list --kind agent.turn --states running` already
   shows it.
3. Journal deltas: the journal keeps step boundaries only. Recording the streamed text there would double-write every
   delta for a client that already has `bus_events`; rejected until a durability backend without a bus needs it.
