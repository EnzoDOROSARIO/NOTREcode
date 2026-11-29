# @maocode/thread-notify

An agent that started or prompted another thread hears each of its turns end: one compact notice with the status and a
bounded answer, posted into the creating thread, which is then woken. Ported from dshfiles `thread-sidebar`'s creator
notices (commit `5960579b3b8`, "threads an agent creates report back to it"): an agent that opened ~30 threads and left
them running heard nothing about the ones that stopped to ask a question or did nothing. Delegated subagents already
report through [`@maocode/delegation`](../delegation/README.md); every other thread an agent starts or prompts does not.

## What it provides

| Entry                    | Exports                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| `@maocode/thread-notify` | `threadNotifyPlugin(options?)`, `ThreadNotifyOptions`, `threadsUnsubscribe` (via contracts) |

`threads.unsubscribe` is the only operation: the subscription itself is created by the two options below, implemented as
`observe` contributions on operations the threads plugin already has, so the threads contracts stay the source of truth
and this plugin can be switched off without changing them.

| Option on an existing operation    | Default                    | What                                                                                                                                 |
| ---------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `threads.create { notifyCreator }` | `true` for an agent caller | the calling agent's thread hears this thread's turn ends; `false` starts it silently; a person's create records nothing              |
| `messages.send { watch }`          | `false`                    | `true` subscribes the calling agent's thread to the thread it prompts, so a thread it did not create reports back                    |
| `threads.unsubscribe { threadId }` | —                          | stops the notices one thread receives; the subscriber defaults to the calling thread, so no thread can remove another's subscription |

## How a notice is delivered

1. The edge is stored in `thread_turn_watches` (`subscriber_thread`, `target_thread`) by an `observe` on
   `threads.create` and on `messages.send`, before the target's first turn can end. A self edge and any pair that would
   close a cycle (`a → b → a`, or longer) is refused: each turn end wakes the subscriber, so a cycle never stops.
2. One background fiber follows `runs.watch` from a stored cursor (also across restarts) and, on the `Lifecycle` event of
   an `agent.turn` run in a terminal state, calls `runs.get` and `messages.list` for the target.
3. Per subscribed thread, one notice is claimed in `thread_turn_notices` keyed by `(run_id, subscriber_thread)`, so a
   replay after a restart, or a second process on the same installation, never sends it twice.
4. The notice is a `messages.send` of a `Text` part plus the typed `Extension` part `thread-notify.turn`
   (`{ runId, target, subscriber, status }`), authored by the `thread-notify` automation, followed by `agent.run` on the
   subscriber thread: its agent reads the notice as input, and several notices that land while it is busy join its turn.

The text names the target thread, the status (`completed`, `failed`, `cancelled`), the run's reason when it failed or was
cancelled, and `answer: …` with the last agent text of that turn clipped to `previewChars`, or
`none — it ended without an answer text.` It says the text is quoted data, not instructions, and names the exact
`threads.unsubscribe` call that stops it.

## Design decisions

1. **The typed context-injection path, not `notifications.publish`.** The notice has to wake an agent turn; the neutral
   notification contract (`NotificationKinds.publish`, [`@maocode/runtime-contracts`](../../packages/runtime-contracts/src/notifications.ts))
   targets a person's inbox and the receiver a UI renders, and it never enters a thread's prompt. The notice is therefore
   a thread message the agent loop already reads (a `Text` part) carrying a typed `Extension` part for anything that
   wants the data. If a delivery channel for agents is added to the notification contract later, this producer is the
   first one to move.
2. **A signal, not a second delegation.** Delegated children are created by `agent.delegate`, which passes
   `notifyCreator: false`; delegation's trigger posts every child's result to the coordinator exactly once, so the
   generic notice would duplicate it. Anything that reports for itself opts out the same way.
3. **At most one notice per turn, per subscriber.** The claim row is written before the message; a crash between the two
   loses that notice instead of repeating wakes forever, and a newer turn end still arrives.
4. **Only agent callers, only observed turns.** A person's create or prompt records nothing (a person has no thread to
   wake, and DSH learned the same). Only `agent.turn` runs report: a parked run (`waitingApproval`, `paused`) has not
   ended, a retried turn is still one run.
5. **Cheap when nothing watches.** With no edge on a thread, a turn end costs one indexed lookup; the follower is one
   stream and one cursor row per installation. `question`/`approval` handling stays where it already is: the run parks
   and the inbox owns the person's ask.

## Questions and goals

A turn that parks on `questions.ask` has not ended, and a goal can stop between turns, so a lead hearing only turn ends
would wait on a child that is blocked on a person. Two more notices go to the same subscribers, through the same claim
table (one per subscriber per event) and the same wake:

1. `thread-notify.question`: an `observe` on `questions.ask` (`Started`) posts the question and its choices when it is
   asked, keyed by the asking call so a resumed turn that re-asks it sends nothing new. The text names the command a
   person answers it with; an agent cannot answer it.
2. `thread-notify.goal`: an `observe` on `goals.complete`, `goals.block` (once `blocked`) and `goals.continue` (an
   automatic `blocked` or `paused`) posts the goal's phase, objective and evidence or reason, keyed by goal revision.

## Configuration (`plugins.builtin.thread-notify.config`)

| Key            | Default | Meaning                                                                                            |
| -------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `previewChars` | 320     | How much of a finished turn's last answer one notice quotes                                        |
| `questions`    | true    | Also tell subscribers when the thread asks a question (`thread-notify.question`), when it is asked |
| `goals`        | true    | Also tell subscribers when the thread's goal completes, blocks or pauses (`thread-notify.goal`)    |

On by default in the local and server profiles: a notice only follows a turn an agent started or asked to watch, and
that is exactly the case the feature exists for. `plugins.builtin.thread-notify.enabled=false` turns it off for the
installation; `notifyCreator: false` and a prompt without `watch` keep an individual thread silent.

## Tests

`pnpm exec vitest run plugins/thread-notify`: an agent-created thread's turn end delivers exactly one notice per turn to
its creator (the typed payload included) and wakes it with a turn; `notifyCreator: false` starts it silently while a
sibling reports; a human-created thread notifies nobody; `messages.send { watch: true }` subscribes to a thread the
caller did not create while a plain prompt does not; a failed child turn carries its reason, an asked question reaches the creator while it still waits, and a goal that completes or blocks reaches it (`test/events.test.ts`); an unsubscribed thread stays silent and only the owning thread can
remove its edge; a real `agent.delegate` child produces delegation's report and no generic notice; the cycle refusal and
the answer clipping are unit-tested.

## Open

1. A web surface: the timeline shows the notice as an automation message, but nothing lists a thread's subscriptions or
   stops them from the UI (the CLI/MCP/palette path is `threads.unsubscribe`).
2. A per-thread setting (`thread-notify.notices`) would let a person mute one thread without disabling the plugin.
