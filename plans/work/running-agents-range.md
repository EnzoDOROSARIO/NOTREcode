# Running agents: a pool between a minimum and a maximum

Owner ask (2026-12-26, `yd8exx5m`): "why only 4 agents working right now? we can have at least 10. btw shouldnt we have somth like a slider range to specify a min/max? & semi-deterministic checks to ensure we always have min that amount & max that amount running? somth like that idk. could be composed with the "running" & "waiting" state etc ofc".

Status: `PREFERRED`, 2026-12-26, main `b1b082e2`. **S0 is built** (the count and `maxUncollected`); S1 to S5 are design only and wait on the council. It extends [deterministic-guards](deterministic-guards.md) R1/A6/S4 — the band already installed here as `timer 5m → delegation.fill` — with the two numbers a person sets, the band kept on events, and a control that shows it. Related: [09](../09-decisions.md) (a slot counts the whole installation), [15](../15-inspiration.md) GC6/TW3, [runs](../../plugins/runs/README.md), [delegation](../../plugins/delegation/README.md), [backlog](../../plugins/backlog/README.md).

## 0. What main does today (read in source, 2026-12-26)

| Fact | Where |
| --- | --- |
| The maximum is one setting for the whole installation; unset means no cap; a person's message starts at once and still counts; lowering it stops nothing | `plugins/runs/src/settings.ts:20`, `plans/09-decisions.md:444` |
| The line for a slot: `runs.goesFirst` threads first, then oldest, said as "Waiting to start: 5 ahead, 20 of 20 slots taken" | `plugins/runs/src/run-slots.ts:53`, `:76`, `plugins/runs/src/slot-place.ts:27` |
| "running" is a run whose shown state is `running`; a parked, in-line or otherwise waiting thread is not counted, and one status item draws it as `{working} running · {inLine} in line`, re-read on `runs.watchLifecycle`, never on a timer | `plugins/runs/src/status-lines.ts:93`, `plugins/threads/src/facts-contracts.ts:123`, `plugins/runs/src/ui-metadata.ts:93` |
| The first form of a minimum: `delegation.fill` starts the gap to `target`, refusing on load, unknown load or an empty queue; serialized, claims with `backlog.start`, skips items a service created. A turn that stopped with work left is already read (`brokeOff`) and resumed once | `plugins/delegation/src/fill.ts:11`, `plugins/delegation/src/plugin.ts:2639`, `:2656`, `plugins/delegation/src/handback-advice.ts:92` |
| It already runs on a timer here: `trg_76d17e25` "R1 band fill: delegation.fill every 5m", `target 12, loadBelow 14, max 6` | `notre triggers list --json` |
| `delegation.maxChildren` counts children that have not **reported**, not children that run: 26 held a place while about 5 had a running turn, and 6 more were refused under a 20-turn cap | `plugins/delegation/src/plugin.ts:731` |
| The control already exists in the kit: `Slider` takes one thumb per value, emits `Moved`/`Committed`, and stops Home/End at the neighbouring thumb | `@effect/ui-kit` `src/Slider.ts` |

So the four agents the owner saw is not the cap: the cap is 20, the band's target is 12, a lead is refused by a count of *unreported* children, and nothing refills the band when the ready queue is empty — nor says so.

## 1. Decisions, and the best argument against each

| #   | Choice | Best argument against |
| --- | ------ | --------------------- |
| D1  | Two settings on the runs plugin, `runs.minRunningTurns` (unset = off) beside the existing `runs.maxRunningTurns`: one owner for the numbers, the counts and the line. | The minimum starts *work*, which delegation and backlog own; a reader looks for it in delegation's settings. Kept: splitting one range across two plugins is worse. |
| D2  | Running = a `runs.list { states: ['running'], kind: 'agent.turn' }` row whose `pendingWait` and `pendingApproval` are null, minus `delegation.fill`'s `exclude` threads: today's `fill.active` arithmetic. | A turn parked on a person resumes at any second and may briefly exceed the maximum. Already true today, and the maximum stops nothing running. |
| D3  | The minimum starts only what a person asked for, in this order: a child whose turn broke off and that nothing wakes (resume), then ready backlog items a person created (`createdBy.kind === 'person'`) **or** that link a thread whose `workstream.thread` answer names an `ask` still `open` in `workstream.asks.list` — the two reads that exist today (`plugins/workstream/src/contracts.ts:199`, `:817`, `ThreadNode.kind` holds `ask` at `:115`, `AskState` at `plugins/workstream/src/markdown.ts:87`), so an agent's item made from a person's words counts and an item with neither source never starts by itself. | An agent's own items with no ask behind them are its plan; refusing them starves a lead that decomposed the work itself. Answer: it may still start them by hand, and a workstream plugin that is off leaves only person-created items, which the line says. |
| D4  | `runs.pool` is the one decision: a read-only operation, counts, limits and queue in, `{ start, idle, words }` out. `planFill` (`plugins/delegation/src/fill.ts:11`) is deleted; `delegation.fill` invokes `runs.pool` and does the starting. | One more operation on a path a timer walks every 5 minutes, and a kernel call where a function would do. Answer: rule 1 and `tooling/plugin-boundaries` leave no shared module to hold it. |
| D5  | Start on events — `runs.watchLifecycle` (a turn settled) and `backlog.watch` (an item became ready) — plus the R1 timer every 5 minutes as a safety net (`0` turns it off). No polling loop. | The event path needs a fiber in delegation following two subscriptions, in a plugin that already runs two (`followLate`, `sweepStalled`). Still cheaper than a new trigger source. |
| D6  | Guards read what exists: load (`host.metrics.load.one` against `delegation.loadBelow`, unknown load starts nothing), free disk (`disk.availableBytes` against `runs.pool.lowDiskBytes`), account room (`accounts.recovery`/`accounts.quota`: none with room past `stopBeforeFullPercent`). **No test-host guard**: nothing a ready item carries says whether its work runs tests — a study, a brief or a design runs none, and full hosts are normal here — so the pool starts anyway and `backlog.dispatchOrder` keeps its own worker check for the work a lane binds to one (`plugins/backlog/src/contracts.ts:820`). | Three reads per decision on a loaded machine. Answer: cached reads, once per event and once per 5 minutes, and each refusal is one line the owner wants. |
| D7  | A start that fails is remembered per item: it waits `runs.pool.retryAfter` (10 min), and after `maxFailures` (2) failed starts it is skipped, set `attention: blocked` with a note, and the owner gets one inbox line. A person's own start clears the count. | Two failures may be one bad minute. Answer: the note carries both errors and the command that clears it, and the queue moves on. |
| D8  | The control is one `Slider` with two thumbs in the popover of the `here` status item, where the number is shown today, and the same two values as settings, as `runs.pool`'s read and as `notre delegation fill` / `notre config set`. No new mutation. | A popover is a poor home for a number that changes behaviour; Settings should own it. Answer: the bar is where the count is read, and Settings gains the same two fields in the same change. |
| D9  | `delegation.maxChildren` counts children whose current run is running or queued and not parked — the pool's own definition — and a separate, larger `delegation.maxUncollected` (32) bounds results nobody collected. | With unreported children uncounted, a lead starts 8 more with 26 results unread and its next turn's context explodes. Answer: bound the pile separately and say so in the refusal; today's count makes a lead wait for a report only its own ended turn can collect. |

Given, not chosen (`MUST`): an account's extra usage is never used (`plugins/ai-accounts/src/accounts.ts:1504`), and the minimum ships off; this installation sets 10, the owner's own words ("we can have at least 10"), and every other installation keeps it off (§8).

## 2. Answer 1 — how others keep a pool between a minimum and a maximum

| Reference | What it counts | Flapping | No work | How it shows |
| --------- | -------------- | -------- | ------- | ------------ |
| Kubernetes HPA (`kubernetes.io/docs/concepts/workloads/autoscaling`) | desired replicas from metrics, clamped to `minReplicas`/`maxReplicas` | a 300 s scale-down stabilization window: it acts on the highest desired value seen in it | it never goes under `minReplicas`, and `minReplicas: 0` is an opt-in gate | `kubectl describe hpa`: current/desired/target, and events naming why it did not scale |
| Buildkite agent autoscaler (`github.com/buildkite/buildkite-agent-scaler`) | pending + running jobs against the group's `MinSize`/`MaxSize` | `ScaleInIdlePeriod`: an instance goes only after **all** its agents were idle that long | it returns to `MinSize` and stays; nothing is started to fill a minimum | the scaler's log lines and the queue in Buildkite |
| Sidekiq (`github.com/sidekiq/sidekiq/wiki/Scaling`) | busy threads per process, queue latency | none: concurrency is a constant per process, so nothing oscillates | an idle worker polls its queue and does nothing | the Web UI's Busy / Queued / Latency |
| Gas City (`docs.gascity.com/getting-started/how-gas-city-works`, [15](../15-inspiration.md) GC6) | each pool's `scale_check` query, every tick, clamped to `min_active_sessions`/`max_active_sessions` | a tick interval plus a floor: idle sessions retire, the floor never does | it retires down to the floor and keeps those | the orchestrator's session and pool counts |
| t3code (`~/.references/t3code/docs/user/workflows.md:71-78`, [15](../15-inspiration.md) TW3) | runs per workflow (`concurrency`) and per named pool (`within("builders", { limit: 4 })`) | failed code steps retry after 5, 20, 80 min; a failed agent step pauses for a person | a pool below its limit starts nothing, and the run list says `Queued` in FIFO | **Queued** on the run row, and the pools named in its steps |

Their clamp arithmetic is ours already; their answer to flapping is a window or an idle period, ours is "never start the same item twice inside `retryAfter`". **None of the five starts work to fill a floor** — that part of the ask is new here, and the reason the minimum must ship off and say why it started anything.

## 3. Answer 2 — what counts as running, and where a waiting thread belongs

Running is D2: an `agent.turn` run in state `running` with no `pendingWait` and no `pendingApproval` — in the product's own words, a thread counted `working` (`plugins/threads/src/facts-contracts.ts:123`). Every other place has its own word, so nothing is counted twice and nothing is lost:

| Where the thread waits | Its state | Counted as | Why not running |
| --- | --- | --- | --- |
| for a slot | `queued`, `facts.inLine` | in line | it holds no slot and does no work |
| for a person (approval, question) | `waitingApproval`, `attention` | waiting | it holds a slot but no model works (`status-lines.ts:93`) |
| for a landing, a timer, a background job | `waiting`, `facts.wake.at` | waiting | nothing of it runs |
| for a child it runs inline | `running`, no `pendingWait` | running | it holds a slot, and the max must count it or parent and child wait on each other (`plans/09:444`) |

## 4. Answer 3 — what may start by itself, in which order, and who chose it

1. A child whose turn broke off and that nothing wakes (`HandbackAdvice.brokeOff`, `handback-advice.ts:92`): resuming it posts `goOnText` into its own thread, the words `delegation.report` already uses, once per child as recorded today.
2. Ready backlog items a person created (`plugins/backlog/src/contracts.ts:116`) or that link a thread whose work is an open ask (D3), in `backlog.list`'s own order (priority, then rank), started with `backlog.start`, which already refuses one that is blocked, claimed or has open children (`plugins/backlog/src/contracts.ts:562`).

Nothing else: no item with neither a person's name nor an open ask behind it (D3), no thread nobody asked to continue, no new task. Who chose the work is the item's `createdBy`, the thread's linked ask, or the person who asked for the thread; when the pool is short, the line names which of the three is missing.

## 5. Answer 4 — when it must not start, and how it stops instead of looping

| Guard | Read | Refusal, in words |
| --- | --- | --- |
| maximum reached | D2's count against `runs.maxRunningTurns` | "20 of 20 running: nothing starts over the maximum" |
| host load | `host.metrics.load.one` ≥ `delegation.loadBelow`, or unreadable | "the machine is loaded (18 of 14): nothing started" |
| free disk | `host.metrics.disk.availableBytes` < `runs.pool.lowDiskBytes` (5 GB) | "3 GB free on the home volume: nothing started" |
| account room | no enabled account with room past `stopBeforeFullPercent` for the item's agent | "every account is spent until 14:20: nothing started" — extra usage is never used |
| the same item | its failed starts inside `retryAfter`, then `maxFailures` | "b:x2k9 failed twice (exit 1, then a timeout): it waits for you" |

Test hosts are deliberately not here (D6): nothing says whether an item runs tests, and a full test host must not stop a study, a brief or a design. The two places that do know keep their own check — `backlog.dispatchOrder` for a lane bound to a worker, and the landing gates on the fleet.

No loop: starts happen on an event or on the safety timer only; a failed start waits `retryAfter` (10 min); after `maxFailures` (2) the item is skipped, set `attention: blocked` with a note, and one inbox line names both errors and the command that clears it. A person's own start clears the count, and nothing retries a start that failed with no new information.

## 6. Answer 5 — how the pool is checked

One read-only operation, `runs.pool`, is the decision: `{ min, max, working, inLine, waiting, load, disk, accounts, queue, now }` in, `{ start: [{ kind: 'resume' | 'item', id }], idle, words }` out. Pure: no write, no clock of its own, so a test replays any day of `runs.statusLines` through it. It is invoked on `runs.watchLifecycle` and `backlog.watch` (a turn settled, an item became ready, a person moved a thumb) and by the R1 timer every 5 minutes as the safety net — a slow timer, not a poll: nothing runs between two events. `delegation.fill` starts what the plan names, one at a time, each claim serialized as today.

## 7. Answer 6 — the control

A text sketch, since nothing is drawn yet; `@effect/ui-kit`'s `Slider` with two thumbs is the control (no new widget):

```
 Running here  ⋯          ← the status item (plugins/runs/src/ui-metadata.ts:93); its label already says the count
┌───────────────────────────────────────────────┐
│ Minimum 4 ────●───────────────●──── Maximum 20 │  Slider, value [4, 20], thumbs labelled Minimum / Maximum
│                ▲ 6 running (now)               │  a tick at working/max, plus <output>
│ 6 of 10: nothing is ready to start             │  the pool's own `idle` reason; absent while the band holds
│ [ What a slot is ]   [ Start 2 now ]           │  the second runs `delegation.fill` once, the CLI's command
└───────────────────────────────────────────────┘
```

- Where: the popover of the `here` status item, where the running count is shown today; on a phone the bar folds into its More sheet, so the same popover opens there, thumbs at 44 px. Keyboard: the kit slider's own (Tab between thumbs, arrows step, Shift with arrows or PageUp/Down large step, Home/End stopping at the neighbour), and one line under it while under the minimum, in `runs.pool`'s own words.
- The same two values on every channel: settings `runs.minRunningTurns` / `runs.maxRunningTurns` (Settings › Runs, and `notre config set`, `plugins/config/src/contracts.ts:221`), the read `runs.pool` (`notre runs pool`), the act `delegation.fill` (`notre delegation fill`, already a CLI command and an MCP tool). Each move is one command, and the control writes through `config.set`, so it has no private path.

## 8. Answer 7 — off by default

`runs.minRunningTurns` unset means no minimum: nothing starts by itself, exactly as today, and the control draws one thumb until a person drags the second. This installation sets it to 10 — the owner's own number, "we can have at least 10" — and no other installation inherits it. `runs.maxRunningTurns` keeps its behaviour and its default (no cap). A feature that spends tokens on its own ships off (`AGENTS.md` § Writing plugins 1), and the timer refuses to arm while the minimum is unset, so a stale trigger cannot start work on an installation that never asked.

## 9. Slices (each ≤ a day, each with its own test)

| Slice | State | Scope | Test |
| ----- | ----- | ----- | ---- |
| S0 | ✓ | `delegation.maxChildren` counts children that work or wait for a slot, not children whose result is unread (D9), beside `delegation.maxUncollected`; two delegations from one coordinator run one after the other; the refusal names the limit with both numbers | `plugins/delegation/test/delegate-limits.test.ts` (5 tests, red before the change: 4 of the 5 fail on the old count) plus `delegation.test.ts`, `isolated-workspaces.test.ts` and `fill.test.ts` kept green: `node --run test:remote -- unit <those four>` → 4 files, 61 tests, 0 red |
| S1 | ○ | `runs.pool` (D4): the plan in one operation, `planFill` deleted, `delegation.fill` invoking it, a case per refusal | `plugins/runs/test/pool-plan.test.ts`: under, at and over the band, unknown load, empty queue, a blocked item, each `idle` word once; `plugins/delegation/test/fill.test.ts` unchanged and green |
| S2 | ○ | `runs.minRunningTurns` and the `runs.pool.*` settings, off by default; `fill` defaulting `target` to the minimum | `plugins/runs/test/pool-settings.test.ts`: unset starts nothing and arms no timer; set to 10 with 6 working starts 4 |
| S3 | ○ | the guards and the per-item failure bound (D6, D7): disk, accounts, workers, `retryAfter`, `maxFailures`, the owner's one line | `plugins/runs/test/pool-guards.test.ts`: each guard refuses in its own words; two failures block the item and start the next; a person's start clears the count |
| S4 | ○ | the event path plus the safety timer (D5): a fiber in delegation following `runs.watchLifecycle` and `backlog.watch`, `runs.pool.every` (300 s, 0 off) | `plugins/delegation/test/pool-events.test.ts` under TestClock: one decision per turn settled, one per item ready, none on a tick while the band holds |
| S5 | ○ | the control (D8) in the `here` popover: the kit `Slider`, the reason line, keyboard, 390 px, Settings' two fields; captures and a `replicate-best` round beside HPA's `kubectl describe hpa`, Buildkite's scaler log and t3code's Queued rows | `plugins/runs/test/pool-range.test.ts` (two panels keep their own value, a key moves one thumb, the line reads the pool's words) plus the captures |

Order: S0 first — it needs no pool and answers the half of the ask the owner feels today. Then S1, S2, S3, S4, then S5, the first slice a person sees and the only one that waits on a council round.

## 10. References, and what we do not take

| Item | Source | Verdict |
| ---- | ------ | ------- |
| clamp between a minimum and a maximum, and saying why it did not scale | HPA, Gas City, Buildkite; `kubectl describe hpa` conditions and events | `ADOPT`: our arithmetic is `planFill`'s already, and `runs.pool.idle` is the reason line on every surface |
| damping the start edge | HPA's 300 s stabilization window, Buildkite's `ScaleInIdlePeriod` | `ADAPT`: `retryAfter` per item and per-event starts; we never stop a running turn, so only the start needs damping |
| a floor that starts work by itself | none of the five | `BUILD`: off by default, and only on work a person asked for (D3) |
| a query per tick that decides demand | Gas City `scale_check` | `REJECT`: our demand is the ready queue and the broken-off children, both operations already; a query language is a second source of truth |
| adopt a live session instead of respawning | Gas City, [15](../15-inspiration.md) GC6 | `REJECT` here: `runs` already resumes a leased turn after a crash (`maxRedrives`), and the pool never replaces a running turn |

## 11. What is left

- [ ] Answer the five open points below with a council, fold its verdict in, then build S1–S5 in order (S0 is built and its own commit); it starts again with the council, and no code of S1 to S5 lands before the lead has read the verdict ^yd8exx5m

The five points a council has to settle: (1) whether a floor that starts work by itself is worth its tokens at all, against all five references declining one; (2) D3's widened rule — an item an agent wrote with neither a person's name nor an open ask behind it never starts by itself, and whether that starves a lead; (3) D7's two failures before an item is blocked, which may be one bad minute; (4) D9's `maxUncollected` of 32, and whether a lead's next turn can carry that many results; (5) D8's home for the range — the status bar popover next to the count, Settings, or both with the bar as the shortcut.
