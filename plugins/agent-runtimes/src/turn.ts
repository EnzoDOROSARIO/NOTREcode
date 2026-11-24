import { type Invocation, Kernel, withInvocation } from '@maocode/kernel'
import { usageRecord } from '@maocode/observability'
import { activity, RunScope } from '@maocode/runs'
import { type MessagePart, messagesSend } from '@maocode/threads/contracts'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import type { ChildProcessSpawner } from 'effect/process'
import { Effect, Ref, Schema } from 'effect'
import {
  ExternalAgentFailure,
  type ExternalEvent,
  ExternalProcessResult,
  type ExternalProtocol,
  type ExternalTurnInput,
  sessionMarkerKind,
} from './contracts.ts'
import { ExternalThreadHistory } from './history.ts'
import { runExternalProcess } from './process.ts'

const participantIdOf = (agent: string) => `agent:${agent}`

const partOf = (event: ExternalEvent): MessagePart | undefined => {
  switch (event._tag) {
    case 'Text':
      return event.text.trim() === '' ? undefined : { _tag: 'Text', text: event.text }
    case 'Reasoning':
      return { _tag: 'Extension', kind: 'agent.reasoning', data: { text: event.text } }
    case 'ToolCall':
      return { _tag: 'ToolCall', callId: event.callId, tool: event.tool, input: event.input }
    case 'ToolResult':
      return { _tag: 'ToolResult', callId: event.callId, output: event.output, isError: event.isError }
    default:
      return undefined
  }
}

const failureHint = (binary: string) =>
  `Check that ${binary} is authenticated and can run in the workspace, read its stderr in the run reason, then call agent.run again. To start a fresh CLI session, load the runtime with { resume: false }.`

export interface TurnDeps {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly binary: string
  readonly args: ReadonlyArray<string>
  readonly protocol: ExternalProtocol
  readonly model: string | undefined
  readonly register: (runId: string, kill: Effect.Effect<void>) => void
  readonly unregister: (runId: string) => void
}

/**
 * One `agent.external` run: spawn the CLI in the thread's workspace on the pending messages, journal the turn as one
 * activity, post its text/tool messages as the external agent, record reported usage, and store its session id.
 */
export const externalTurnBody = (deps: TurnDeps) => (input: ExternalTurnInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runId = (yield* RunScope).runId
    const as: Invocation = {
      participant: { id: participantIdOf(input.agent), kind: 'agent', onBehalfOf: { id: input.user.id, kind: input.user.kind } },
      scope: { thread: input.threadId },
      correlationId: runId,
    }
    const prompt = yield* ExternalThreadHistory.prompt({ threadId: input.threadId, after: input.after, through: input.through, agent: input.agent })
    if (prompt.trim() === '')
      return yield* new ExternalAgentFailure({
        message: `no pending messages for ${input.agent} on thread ${input.threadId}`,
        hint: 'Post a message with messages.send, then call agent.run.',
      })
    // As the agent, in the thread: a per-thread workspace plugin resolves this thread's directory, not the project's.
    const root = yield* kernel.invoke(workspaceRoot, {}).pipe(withInvocation(as))
    const sessionId = yield* Ref.make<string | null>(input.sessionId)
    const model = yield* Ref.make<string | null>(null)
    const failure = yield* Ref.make<string | null>(null)
    const toolCalls = yield* Ref.make(0)

    const post = (parts: ReadonlyArray<MessagePart>) => {
      const [first, ...rest] = parts
      if (first === undefined) return Effect.void
      const nonEmpty: [MessagePart, ...Array<MessagePart>] = [first, ...rest]
      return Effect.asVoid(kernel.invoke(messagesSend, { thread: input.threadId, parts: nonEmpty }).pipe(withInvocation(as)))
    }

    const onEvents = (events: ReadonlyArray<ExternalEvent>) =>
      Effect.gen(function* () {
        const parts: Array<MessagePart> = []
        // Events are applied in stream order: a session marker or usage line must land before the parts on the same line.
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
        for (const event of events) {
          if (event._tag === 'Session') {
            yield* Ref.set(sessionId, event.sessionId)
            if (event.sessionId !== input.sessionId)
              yield* post([{ _tag: 'Extension', kind: sessionMarkerKind, data: { agent: input.agent, sessionId: event.sessionId } }])
            continue
          }
          if (event._tag === 'Model') {
            yield* Ref.set(model, event.model)
            continue
          }
          if (event._tag === 'Failure') {
            yield* Ref.set(failure, event.message)
            continue
          }
          if (event._tag === 'Usage') {
            if (event.inputTokens === 0 && event.outputTokens === 0) continue
            yield* kernel
              .invoke(usageRecord, {
                provider: event.provider,
                model: event.model ?? (yield* Ref.get(model)) ?? deps.model ?? deps.protocol.defaultModel,
                thread: input.threadId,
                inputTokens: event.inputTokens,
                outputTokens: event.outputTokens,
                cachedTokens: event.cachedTokens,
                costMicros: event.costMicros,
                measured: true,
              })
              .pipe(
                withInvocation(as),
                // The tokens are spent either way; a broken meter must not lose the answer.
                Effect.catch(error =>
                  Effect.logWarning('usage.record failed; this external turn is not counted against budgets', { agent: input.agent, error: String(error) }),
                ),
              )
            continue
          }
          const part = partOf(event)
          if (part !== undefined) parts.push(part)
          if (event._tag === 'ToolCall') yield* Ref.update(toolCalls, count => count + 1)
        }
        yield* post(parts)
      })

    const outcome: ExternalProcessResult = yield* activity(
      'external',
      () =>
        runExternalProcess(deps.spawner, {
          binary: deps.binary,
          extraArgs: deps.args,
          cwd: root.root,
          protocol: deps.protocol,
          prompt,
          sessionId: input.sessionId,
          register: kill => deps.register(runId, kill),
          unregister: () => deps.unregister(runId),
          onEvents,
        }),
      { output: ExternalProcessResult },
    )
    // A cancel that arrived while the CLI ran applies here, before its outcome is interpreted.
    yield* activity('settle', () => Effect.succeed({}), { output: Schema.Struct({}) })
    const storedSession = yield* Ref.get(sessionId)
    const reportedFailure = yield* Ref.get(failure)
    if (reportedFailure !== null)
      return yield* new ExternalAgentFailure({
        message: `the external agent reported a failure: ${reportedFailure}${outcome.stderr === '' ? '' : ` (stderr: ${outcome.stderr})`}`,
        hint: failureHint(deps.binary),
      })
    if (outcome.exitCode !== 0)
      return yield* new ExternalAgentFailure({
        message: `the external agent exited with ${outcome.exitCode === null ? 'a signal' : `code ${outcome.exitCode}`}${outcome.signal === null ? '' : ` (${outcome.signal})`}${outcome.stderr === '' ? '' : ` (stderr: ${outcome.stderr})`}`,
        hint: failureHint(deps.binary),
      })
    return { sessionId: storedSession ?? input.sessionId, exitCode: outcome.exitCode, toolCalls: yield* Ref.get(toolCalls) }
  })
