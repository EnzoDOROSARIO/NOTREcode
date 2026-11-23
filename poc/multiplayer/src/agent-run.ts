import { Kernel, type Participant, withInvocation } from '@maocode/kernel'
import { Effect, Schedule, type Scope, Stream } from 'effect'
import { messagesSend, messagesWatch } from './messages.ts'

export interface AgentRunOptions {
  readonly thread: string
  readonly agent: Participant
  readonly startedBy: Participant
  readonly runId: string
  /** Posts a progress message on this interval; omitted means the agent only replies. */
  readonly progressEvery?: number
}

/**
 * A server-side agent run. It is a participant like any client and goes through the same operations, but it lives
 * in the installation's scope, not in a connection, so it keeps working when every client disconnects.
 */
export const startAgentRun = Effect.fn('agent run')(function* (options: AgentRunOptions): Effect.fn.Return<void, never, Kernel | Scope.Scope> {
  const kernel = yield* Kernel
  const as = (onBehalfOf: Participant, correlationId: string) => withInvocation({ participant: { ...options.agent, onBehalfOf }, scope: {}, correlationId })

  // The agent reads through `messages.watch` as itself, so participant-matched contributions (redaction) shape what it sees.
  const replies = kernel.stream(messagesWatch, { thread: options.thread }).pipe(
    Stream.flatMap(event => (event._tag === 'Delta' ? Stream.succeed(event.message) : Stream.empty)),
    Stream.filter(message => message.author.kind !== 'agent'),
    Stream.runForEach(message =>
      kernel
        .invoke(messagesSend, { thread: options.thread, text: `seen: ${message.text}` })
        .pipe(as({ id: message.author.id, kind: message.author.kind }, message.correlationId)),
    ),
    withInvocation({ participant: options.agent, scope: {}, correlationId: options.runId }),
  )
  yield* Effect.forkScoped(Effect.orDie(replies))

  const progressEvery = options.progressEvery
  if (progressEvery === undefined) return
  let step = 0
  const progress = Effect.suspend(() => kernel.invoke(messagesSend, { thread: options.thread, text: `progress ${++step}` })).pipe(
    as(options.startedBy, options.runId),
    Effect.repeat(Schedule.spaced(progressEvery)),
  )
  yield* Effect.forkScoped(Effect.orDie(progress))
})
