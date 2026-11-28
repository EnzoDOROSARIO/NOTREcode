# @maocode/plans

A plan is an ordered list of steps, each an instruction plus the win condition that makes it done (gap from
`plans/32-plans-as-steps.md`). It runs as one durable `plan.run`, so it survives a restart, waits for a person or an
event without a process holding the thread, and journals every round. On every channel: agent tool, MCP, `mao plans …`
and the web palette, from one declaration (`exposures.ts`).

A goal (`@maocode/goals`) stays its own plugin: it is the loop with prose as its stop rule, a plan is the loop with a
condition per step and a position in a sequence. A profile enables whichever it wants; nothing aliases one onto the
other.

## Shape

```ts
type Condition =
  | { _tag: 'Checks'; checks?: string[] } // deterministic: checks.run then checks.done
  | { _tag: 'Judge'; criteria: string; agent?: string } // a separate judgement, through decide.ask
  | { _tag: 'Approval'; reason: ApprovalReason; by?: string[]; note?: string; timeoutHours?: number }
  | { _tag: 'Event'; name: string; where?: WhereClause[]; timeoutHours?: number }

type Step = {
  key: string // stable journal key
  title?: string
  run?: Action[] // declarative work first: the trigger action union
  do?: string // the agent instruction a round follows; empty for a pure gate
  condition: Condition
  loop?: StepLoop // maxRounds (default 20, cap 256), maxCostMicros, timeoutMillis, stallRounds
  onFail?: { repair: string } // one repair round with this instruction, then the loop continues
  after?: Action[] // runs once the condition holds, before the next step
}
```

## Operations

| Operation       | Kind         | What                                                                                                                                                                                                |
| --------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plans.start`   | mutation     | `{ threadId?, plan }` or `{ threadId?, stepsFrom: "todos" }` → the plan's summary. One open plan per thread. Refuses a gate that names no reason, a repeated step key and a step that does nothing. |
| `plans.get`     | query        | The thread's newest plan (or one by `id`): its steps, each step's condition and state, and the run behind it. `plan: null` for a thread with none.                                                  |
| `plans.list`    | query        | Newest first, `threadId` and `limit`; each row names its run's state and current step.                                                                                                              |
| `plans.pause`   | mutation     | Pauses at the next activity boundary.                                                                                                                                                               |
| `plans.resume`  | mutation     | Resumes from the journal. **Persons only.**                                                                                                                                                         |
| `plans.cancel`  | mutation     | A parked plan at once, a running one at its boundary; idempotent, `reason` recorded.                                                                                                                |
| `plans.extend`  | mutation     | `{ rounds: 1–32, justification }` onto the step parked at its round cap (`plan.extend`), never past 256.                                                                                            |
| `plans.approve` | mutation     | Answers the gate a step waits on. **Persons only**, never whoever did the step's work.                                                                                                              |
| `plans.reject`  | mutation     | Rejects the gate: the step parks instead of failing, so the work is not lost.                                                                                                                       |
| `plans.watch`   | subscription | The thread's plan, then each event of its run.                                                                                                                                                      |

```sh
mao plans start <thread> --steps-from todos
mao plans show [thread]          # MAO_THREAD_ID inside an agent turn
mao plans list [--thread <id>] | pause <id> | resume <id> | cancel <id> --reason '…'
mao plans approve <id> | reject <id> --reason '…' | extend <id> --rounds 5 --justification '…'
```

## A human gate is rare, and says why

An agent works and decides on its own. It asks a person only for an action it must not take alone, and that is what the
step's `reason` names: `destructive`, `production`, `money`, `secrets`, `permissions`, or `requested-by-user` when the
user asked to review the work. A plan whose `Approval` step names no reason is refused with the list, before anything
starts: a gate without a reason is a rubber stamp.

The approvers of a step are the plan's owner plus the participants the step names in `by`. The agent, bot or service
that did the step's work can never approve it, and neither can an agent at all.

## Storage

One row per plan (`plans`): id, thread, title, run id, owner, creator and timestamps. The run is the state machine and
its journal the evidence; the row only answers which run is a thread's plan. `runs.retention` prunes settled runs, so
leave it off for `plan.run` (or prune by kind): a plan is evidence.

## Status

Chunk A of `plans/32-plans-as-steps.md` ships the data and the operations, with `run-kind.ts` journaling one activity
per step so the projection and the refusals are real. The engine that runs a step's rounds, its conditions, the stall
fingerprint and the `plan.extend` wait is chunk B, on these contracts.
