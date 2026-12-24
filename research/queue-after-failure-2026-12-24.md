# What should happen to waiting messages when a turn ends badly? (2026-12-24)

**Answer: the kind of ending should decide, not a count of failures.** Recommended first step: store why each turn
ended, hold the queue on every bad ending except a limit that hit before any work began, and show the cause and the next
step above the queue. Continuing cut work by itself comes second, once a "continue" exists that does not send the message
again. The council did not reach its bar of 8, so this note is evidence, not a settled design.

**Decided afterwards (orchestrator, 2026-12-24; the owner may veto; `plans/09-decisions.md`):** option 1 now with one
change, option 2 as its own item (`c8n4x2hq`). After a restart or a closed session the waiting messages do go on by
themselves once the old process is proven gone, with one line that says so; without that proof after 60 s they hold.
Agent mail, timers and wakes never wait longer than before. A hold a person made ends only by a person.

## The two options

|                                                 | Option 1: hold and explain (recommended first)                         | Option 2: option 1, then continue once                                                      |
| ----------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Limit, no work begun, refill time known         | goes on by itself at the refill                                        | same                                                                                        |
| Limit in the middle of work                     | held, with the cause                                                   | continued at the refill; held if it spends the whole limit again                            |
| Limit, no time known                            | held; usage is read again, one alert after 2 h                         | same                                                                                        |
| Server restart, or the worker is confirmed gone | held; Retry or Send now                                                | continued once, then the queue goes on; a second loss is held                               |
| Unknown whether the message arrived             | held; Retry or Send now                                                | the transcript decides; unreadable is held                                                  |
| A person pressed stop                           | held until Resume                                                      | same                                                                                        |
| Sign-in, set-up, everything else                | held; goes on after a good sign-in or repair                           | same, plus one delayed try after an outage                                                  |
| New code                                        | a typed ending per run, an account-wide hold, the sentence on the page | also a "continue" that never resends, a transcript check, proof that the old worker is gone |

Both options: the same rules for messages of people and of agents; only a person sends past a hold; one alert per cause;
Send now, Edit and Remove on each message. An unknown ending counts as "held for a person".

Cost of option 1: a queue behind a lost turn goes on by itself today and would then wait for a person. It therefore does
not meet the wish that a queue cut by a server restart goes on alone; only option 2 does.

## What the code did before that decision (read, 2026-12-24)

1. `sendAfter` (`plugins/agent-loop/src/queue.ts`) sends the next message after a completed turn, or after a failure
   whose reason text contains `delivery uncertain`. Every other failure or stop holds the queue, without a stated cause.
2. That exception has a written reason: the lost post "will never be answered, and the queue would otherwise wait on it
   forever". Holding instead is safe only if every hold ends in a check or a visible request to a person.
3. The exception works against Retry: once a later turn ran, `resumeUncertain`
   (`plugins/agent-runtimes/src/contributions/runs-control.ts`) refuses to resume the lost one.
4. `agent-runtimes.handoverRetry` (owner-approved 2026-12-21, `plans/work/handover-cli-retry.md` §4) can already resume a
   lost turn once. Live value: `manual`, the default. It resumes the stored session but sends the latest input again and
   may repeat the tool call in flight. With `auto`, resume and queue act on the same failure; which one wins was not tested.
5. The limit and sign-in endings of a CLI are recognised by matching text, and only when the turn produced nothing. A
   restart and an unknown receipt can end with the same text. A pause exists per thread, not per account.

## Measured (live database, read-only, 14 days, classes by matching the error text)

13,273 ended turns: 12,652 completed, 518 failed, 103 cancelled. The classes below are approximate: at least 3 of the 38
"restart or drain" failures were really a prompt that was too long.

| Failed because                      | Turns                 |
| ----------------------------------- | --------------------- |
| usage limit                         | 193 (146 name a time) |
| session or CLI ended                | 114                   |
| unknown whether the message arrived | 86                    |
| not configured                      | 31                    |
| restart or drain                    | 38                    |
| context full                        | 1                     |
| other                               | 55                    |

Runs of failures before a turn that did not fail: 247 single, 53 double, 18 of three or more. "Two in a row" would
therefore act late on a limit and still not know the cause. No sign-in failure was confirmed in this period.

Messages of people caught behind such a turn are rare: in the 14 days at most two (one sent later, one whose delivery is
unknown). 18 queue rows of any sender were queued behind a failure, and 133 turns ended with agent mail still unread.

## How others do it

1. Codex TUI (openai/codex a4f5ee36, `codex-rs/tui/src/chatwidget/`): sends the next message after ordinary errors, holds
   on a limit until usage was read again, and keeps a message of unknown delivery out of automatic sending.
2. SQS FIFO: nothing further of a group is delivered until the first message is deleted or visible again.
3. Postfix: separates mail retried with growing waits from mail held until an administrator acts.
4. Temporal, Sidekiq, Inngest: retry by default, with errors marked as not worth retrying.

## Council

| Version              | Opus 5.6                 | DeepSeek 4.1 Flash |
| -------------------- | ------------------------ | ------------------ |
| v1                   | 6                        | 6                  |
| v2, rule text only   | 7, ship with two changes | 4, do not ship     |
| v2, reading the code | 6, not as written        | not asked          |

A Codex seat was left out: it would have meant choosing another account. Points that remained, all for option 2:

1. Never continue over an outside action (mail, payment, post) whose result is not recorded: hold it for a person.
2. One live worker per conversation; "Send now" never runs beside one that may still be alive.
3. Store the "one time" mark before continuing, or a second restart forgets it.
4. Resume after a person's stop must say whether the stopped message continues.
