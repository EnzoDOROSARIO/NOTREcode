---
work: plan
id: nwcw28ka
workstream: rcjhw814
short: NoticeWakes
audience: internal
---

# A finished turn no longer wakes a thread that will wake anyway

Status: `DECIDED` (orchestrator, 2026-12-28). First part of the ask `bhrvxn5w`, one revision in `plugins/thread-notify`.

## Rules

1. **Wakes at once, as before:** a question, a turn that did not complete (failed, cancelled, stopped by a limit), a goal that is blocked or paused.
2. **Waits:** a run with state `completed`, a goal with phase `complete`. The notice is posted at once as a message, without `agent.run`; the reader's next turn reads it.
3. **Muted:** as before. Posted, never wakes, and never counts as waiting.
4. **Never asleep for ever:** when a waiting notice is posted and nothing else will start the reader, start one turn through the same `agent.run` path as before, for the same `actsFor` as the newest waiting notice. One turn for all waiting notices of that reader, not one each.

### When something else will start the reader (`armed`)

Any one of these:

- the reader has a turn of its own that is not terminal (running, queued, parked);
- a subagent of its own is running or queued, or has ended and not reported yet;
- its last turn waits on background jobs: the fact `backgroundJobs`, not `jobs` (a dev server would count there for ever);
- a clock wake of its own is due within 30 minutes.

Not armed: watches, timers later than 30 minutes, wakes marked `dead`, open questions of an ended turn, other threads it only watches. Something that cannot be read (triggers or delegation switched off, a failed read) counts as not armed, with one log line: one turn too many is better than a sleeping lead.

The armed decision is a pure function over what was read, and the check lives with it in `plugins/thread-notify/src/reader-wake.ts`. Reads go through operations and facts, never another plugin's tables. The `wake` thread fact is filled only for threads with a parent, so a lead's own timers are read from its triggers.

### When the check runs

- after a waiting notice was posted;
- when a turn of that reader ends (`followSettles` already sees every run settle; a reader with nothing waiting pays one indexed read);
- after a restart, for every reader with waiting notices, only where `HostLifetime.recoverRuns` is not false;
- while armed: again when that clock wake is due, at latest after 30 minutes. One scheduled fiber per reader in the plugin's scope, replaced and not added, using `Clock`. No polling loop.

The waiting flag is the `waiting` column on `thread_turn_notices` (migration `006-thread-notify-waiting`, indexed for "waiting notices of this reader"). It is set in the same statement that marks the notice posted, and cleared once `agent.run` answered, `NothingToRun` included: that means a turn already read it. A stop between posting and waking neither loses the wake nor repeats the message.

## Texts

`threads.subscribe`, `threads.create` `notifyCreator`, `messages.send` `watch`, the plugin README and the feature entries say: "A question, a failure or a stopped goal wakes you at once. A finished turn waits for your next turn; you are woken for it only when nothing else will wake you."

## Later parts (not in this revision)

- notices through agent mail
- one block for many notices
- a `wake` setting in place of mute
- a cap on failure wakes

## Open

- [ ] A wake runs on the agent it names, with that agent's own session; when it cannot, it says so on the thread and keeps the provider. On 2026-12-28 two timer wakes that named claude-code started a Vibe turn (runs a175265b, 2dd8075f), failed on a used-up limit and each left a waiting resume run. Not checked in code: it may pick up an old Vibe session (the run input carried its sessionId). Waits for this first part to land; red test first. Orchestrator mail 138f58ce. ^wkprv7da
- [ ] The native loop starts a next turn for a quiet message that arrives after its last model call (`leftBy` in agent-loop's turns.ts reads `isInput` without the quiet flag). Same as today, so no regression; waits for this part to land. ^ntvqt4ms
