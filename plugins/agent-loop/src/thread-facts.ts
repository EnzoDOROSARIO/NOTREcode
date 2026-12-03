import { contribute, Kernel, whenLoaded } from '@maocode/kernel'
import { runsList } from '@maocode/runs/contracts'
import { messagesList } from '@maocode/threads/contracts'
import { type ThreadFacts, threadsFacts } from '@maocode/threads/facts'
import { Effect } from 'effect'
import { turnRunKind } from './contracts.ts'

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

const factsOf = (facts: ThreadFacts) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const [last] = yield* kernel.invoke(runsList, { kind: turnRunKind, threadId: facts.thread, limit: 1 })
    if (last === undefined) return facts
    if (working.includes(last.state)) return { ...facts, state: 'working' as const, activity: yield* activityOf(facts.thread) }
    if (waiting.includes(last.state))
      return { ...facts, state: 'waiting' as const, activity: last.pendingApproval === null ? 'Waiting' : 'Waiting for approval' }
    if (last.state === 'failed') return { ...facts, state: 'failed' as const }
    return facts
  }).pipe(Effect.orElseSucceed(() => facts))

export const threadFactsContribution = whenLoaded(
  contribute(threadsFacts).finalize({
    name: 'agent-loop-state',
    map: output => Effect.map(Effect.forEach(output.facts, factsOf, { concurrency: 8 }), facts => ({ facts })),
  }),
)
