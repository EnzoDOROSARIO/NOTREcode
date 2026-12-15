import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { runsGet, runsList } from '@notrecode/runs/contracts'
import { messagesList, threadsGet, threadsList } from '@notrecode/threads/contracts'
import { type ThreadFacts, threadsCounts, threadsFacts } from '@notrecode/threads/facts'
import { ThreadSections } from '@notrecode/threads/thread-sections'
import { Effect, Option, Schema } from 'effect'
import { turnRunKind } from './contracts.ts'
import { questionsList } from './question-contracts.ts'

/** The thread list row's state and activity (`threads.facts`): what the thread's last turn is doing, in a few words. */

const working: ReadonlyArray<string> = ['queued', 'running']
const waiting: ReadonlyArray<string> = ['waitingApproval', 'waiting', 'paused']

/** `Using fs.read` while a tool call has no result yet, `Thinking` otherwise. */
const activityOf = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const page = yield* kernel.invoke(messagesList, { thread: threadId, order: 'desc', limit: 4 })

    const answered = new Set(page.messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolResult' ? [part.callId] : []))))
    for (const message of page.messages)
      for (const part of message.parts.toReversed()) if (part._tag === 'ToolCall' && !answered.has(part.callId)) return `Using ${part.tool}`
    return 'Thinking'
  }).pipe(Effect.orElseSucceed(() => 'Thinking'))

/** The fleet worker a turn was bound to (`agent.run { execution }`), or `''` when it ran here. */
const BoundTurn = Schema.Struct({ execution: Schema.optionalKey(Schema.Struct({ workerId: Schema.String })) })
const workerOf = (input: typeof Schema.Json.Type) =>
  Option.match(Schema.decodeUnknownOption(BoundTurn)(input), { onNone: () => '', onSome: bound => bound.execution?.workerId ?? '' })

/**
 * The tool each thread's run waits on the person for, by thread: any run kind (a turn, a CLI's question, a workflow), so a
 * row waiting on someone is grouped under Needs you whatever parked it. One read for the whole page.
 */
const personWaits = Effect.gen(function* () {
  const kernel = yield* Kernel
  const parked = yield* kernel.invoke(runsList, { states: ['waitingApproval'], limit: 500 })

  return new Map(
    parked.flatMap(run =>
      run.threadId === null || run.pendingApproval === null ? [] : [[run.threadId, run.pendingApproval.request?.tool ?? 'approval'] as const],
    ),
  )
}).pipe(Effect.orElseSucceed(() => new Map<string, string>()))

/** The runs still going on a thread that the list draws it working or waiting for (`ThreadSections.runRowState`). */
const goingOn: ReadonlyArray<'queued' | 'running' | 'waitingApproval' | 'waiting' | 'paused'> = ['queued', 'running', 'waitingApproval', 'waiting', 'paused']

/**
 * The row state the thread's runs still going give it, by the list's own live reading: an external CLI's turn, or a
 * CLI session's background work, works as an agent loop turn does. `null` when none moves the row.
 */
const liveStateOf = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runs = yield* kernel.invoke(runsList, { threadId, states: goingOn, limit: 20 })
    const states = runs.map(ThreadSections.runRowState)

    return states.includes('working') ? ('working' as const) : states.includes('waiting') ? ('waiting' as const) : null
  }).pipe(Effect.orElseSucceed(() => null))

/** The words a row says for a run of another kind that moves it: what its thread is doing, or that it waits. */
const liveFacts = (facts: ThreadFacts, state: 'working' | 'waiting') =>
  Effect.map(state === 'working' ? activityOf(facts.thread) : Effect.succeed('Waiting'), activity => ({ ...facts, empty: false, state, activity }))

const factsOf = (base: ThreadFacts, waits: ReadonlyMap<string, string>) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const waitingOn = waits.get(base.thread)
    const [last] = yield* kernel.invoke(runsList, { kind: turnRunKind, threadId: base.thread, limit: 1 })
    if (waitingOn !== undefined && (last === undefined || !working.includes(last.state)))
      return { ...base, empty: false, state: 'waiting' as const, activity: 'Waiting for you', waitingOn }
    const live = last !== undefined && (working.includes(last.state) || waiting.includes(last.state)) ? null : yield* liveStateOf(base.thread)
    if (last === undefined) {
      if (live !== null) return yield* liveFacts(base, live)
      if (!base.empty) return base
      const [any] = yield* kernel.invoke(runsList, { threadId: base.thread, limit: 1 })
      return any === undefined ? base : { ...base, empty: false }
    }
    // The binding is the turn's input, which the summary leaves out: one read of the last turn per row.
    const detail = yield* kernel.invoke(runsGet, { runId: last.runId }).pipe(Effect.option)
    const facts = {
      ...base,
      empty: false,
      host: Option.match(detail, { onNone: () => '', onSome: found => workerOf(found.input) }),
      startedAt: last.createdAt,
      endedAt: working.includes(last.state) || waiting.includes(last.state) ? null : last.updatedAt,
      model: last.agent?.model ?? '',
    }
    if (working.includes(last.state)) return { ...facts, state: 'working' as const, activity: yield* activityOf(facts.thread) }

    if (waiting.includes(last.state))
      return { ...facts, state: 'waiting' as const, activity: last.pendingApproval === null ? 'Waiting' : 'Waiting for approval' }
    if (live !== null) return yield* liveFacts(facts, live)

    if (last.state === 'failed') return { ...facts, state: 'failed' as const }
    return facts
  }).pipe(Effect.orElseSucceed(() => base))

/**
 * A thread's draft mark (`threads.list`): a thread with any run — a turn running, parked or finished without posting a
 * message — was used, so it is never an empty draft. Reads runs only for the ids a page already marked empty.
 */
const hasAnyRun = Effect.fn('threads any run')(function* (threads: ReadonlyArray<string>) {
  const kernel = yield* Kernel

  return yield* Effect.forEach(
    threads,
    thread =>
      kernel.invoke(runsList, { threadId: thread, limit: 1 }).pipe(
        Effect.map(runs => runs.length > 0),
        Effect.orElseSucceed(() => false),
      ),
    { concurrency: 8 },
  )
})

const threadListEmptyContribution = whenLoaded(
  contribute(threadsList).finalize({
    name: 'agent-loop-used',
    map: output =>
      Effect.gen(function* () {
        if (output.empty.length === 0) return output
        const used = yield* hasAnyRun(output.empty)
        const empty = output.empty.filter((_, index) => !used[index])

        return empty.length === output.empty.length ? output : { ...output, empty }
      }),
  }),
)

const threadFactsContribution = whenLoaded(
  contribute(threadsFacts).finalize({
    name: 'agent-loop-state',
    map: output =>
      Effect.gen(function* () {
        const waits = yield* personWaits

        return { facts: yield* Effect.forEach(output.facts, base => factsOf(base, waits), { concurrency: 8 }) }
      }),
  }),
)

/** Of these threads, the ones in `project` (every one when no project is asked). */
const inProject = Effect.fn('threads count in project')(function* (threads: ReadonlyArray<string>, project: string | undefined) {
  if (project === undefined) return threads.length
  const kernel = yield* Kernel
  const inside = yield* Effect.forEach(
    threads,
    thread =>
      kernel.invoke(threadsGet, { thread }).pipe(
        Effect.map(found => found.project === project),
        Effect.orElseSucceed(() => false),
      ),
    { concurrency: 8 },
  )

  return inside.filter(Boolean).length
})

/**
 * The thread list's Working count (`threads.counts`): threads with a run the list draws working or waiting
 * (`ThreadSections.runRowState`: a turn, ours or an external CLI's, queued, running, waiting or parked, or any run parked
 * on work that still goes on), or waiting on the person.
 */
const workingCount = (project: string | undefined) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const active = yield* kernel.invoke(runsList, { states: goingOn, limit: 500 })
    const moving = active.filter(run => ThreadSections.runRowState(run) !== null)
    return yield* inProject([...new Set(moving.flatMap(run => (run.threadId === null ? [] : [run.threadId])))], project)
  }).pipe(Effect.orElseSucceed(() => 0))

/**
 * Threads blocked on the caller (`threads.counts` attention, the rail's red badge): a turn waiting for an approval, or a
 * question asked of the caller and not answered, counted in the thread it is relayed to (where the person answers it).
 */
const attentionCount = (project: string | undefined) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const approvals = yield* kernel.invoke(runsList, { kind: turnRunKind, states: ['waitingApproval'], limit: 500 }).pipe(Effect.orElseSucceed(() => []))
    const questions = yield* kernel.invoke(questionsList, { status: 'open', limit: 200 }).pipe(Effect.orElseSucceed(() => []))
    const threads = new Set([
      ...approvals.flatMap(run => (run.threadId === null ? [] : [run.threadId])),
      ...questions.flatMap(question => [question.relayThreadId ?? question.threadId ?? ''].filter(thread => thread !== '')),
    ])
    return yield* inProject([...threads], project)
  }).pipe(Effect.orElseSucceed(() => 0))

const threadCountsContribution = whenLoaded(
  contribute(threadsCounts).finalize({
    name: 'agent-loop-working',
    map: (output, input) =>
      Effect.map(Effect.all([workingCount(input.project), attentionCount(input.project)], { concurrency: 2 }), ([working, attention]) => ({
        ...output,
        working,
        attention,
      })),
  }),
)

export const threadListContributions = [threadFactsContribution, threadCountsContribution, threadListEmptyContribution]
