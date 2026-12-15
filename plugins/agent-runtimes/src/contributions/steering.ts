import { AgentLoopFailure, agentRun, agentSteer, SteerUnsupported } from '@notrecode/agent-loop/contracts'
import { contribute, type Contribution } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet } from '@notrecode/runs/contracts'
import { messagesSend } from '@notrecode/threads/contracts'
import { Effect, Option } from 'effect'
import { ClaudeSessions } from '../claude-session.ts'
import { activeStates, runErrorTags, runsFailure } from './run-common.ts'
import type { ContributionDomain, RuntimeSources } from './sources.ts'

/**
 * A CLI turn reads its prompt once, at spawn (stdin is closed after it), so its next safe point is the end of the turn:
 * while it runs, the message goes into the thread's queue (`agent.queue.add`, stored before this answers) and is sent as
 * the next turn, resuming the same CLI session, once this one completes, also after a restart. A turn that already ended
 * gets its new turn at once. `now` would need the CLI to accept input mid-turn, which `claude -p` and `codex exec` do not
 * here (plans/work/claude-runtime.md D1); a warm Claude Code session's running turn reads it on its live stdin (S9).
 */
const steering = (sources: RuntimeSources): ReadonlyArray<Contribution> => [
  contribute(agentSteer).around({
    name: sources.definition.id,
    band: 'policy',
    wrap: next => input =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const detail = yield* kernel
          .invoke(runsGet, { runId: input.runId })
          .pipe(Effect.catchTag(runErrorTags, error => (error._tag === 'RunNotFound' ? Effect.succeed(null) : Effect.fail(runsFailure(error)))))
        if (detail === null || detail.kind !== sources.kind) return yield* next(input)
        const mode = sources.queuesSteering ? 'next-step' : (input.mode ?? 'next-step')
        const warm = activeStates.some(state => state === detail.state) ? ClaudeSessions.turnOf(input.runId) : undefined
        const live = warm === undefined ? Option.none() : yield* sources.steerLive({ runId: input.runId, warm, text: input.text, mode })
        if (Option.isSome(live)) return live.value
        // A warm turn that settled before the steer joined it reads nothing more: the message waits for the next turn.
        if (mode === 'now' && warm === undefined)
          return yield* new SteerUnsupported({
            runId: input.runId,
            mode,
            hint: `${sources.definition.id} reads its prompt only when it starts; steer with mode "next-step" (the message starts the next turn), or agent.interrupt the run and send it.`,
          })
        const turn = sources.decodeTurnInput(detail.input)
        if (turn._tag === 'None') return yield* next(input)
        const threadId = turn.value.threadId
        /** The turn that answers the steering message: it keeps the explicit model the journaled turn was asked for. */
        const nextTurn = (thread: string, model: string | undefined): typeof agentRun.input.Type => ({
          threadId: thread,
          agent: sources.definition.id,
          ...(model === undefined ? {} : { model }),
          ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
        })
        if (activeStates.some(state => state === detail.state)) {
          const queued = yield* kernel.invoke(sources.queueAdd, { threadId, text: input.text }).pipe(
            Effect.mapError(
              error =>
                new AgentLoopFailure({
                  message: `the message could not be stored for the next turn: ${error._tag}`,
                  hint: 'Send it again once the turn ends, or check the agent-loop plugin with notre plugins list.',
                }),
            ),
          )
          return { runId: input.runId, queuedId: queued.queued.id, mode, delivered: 'queued' as const }
        }
        const invocation = yield* CurrentInvocation
        const message = yield* kernel
          .invoke(messagesSend, {
            thread: threadId,
            parts: [{ _tag: 'Text', text: input.text }],
            ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
          })
          .pipe(effect =>
            input.idempotencyKey === undefined
              ? effect
              : Effect.provideService(effect, CurrentInvocation, { ...invocation, correlationId: input.idempotencyKey }),
          )
        const started = yield* sources.start(nextTurn(threadId, turn.value.model))

        return { runId: started.runId, messageSeq: message.seq, messageId: message.id, mode, delivered: 'new-run' as const }
      }),
  }),
]

export const steeringDomain: ContributionDomain = { file: 'steering.ts', order: 6, build: steering }
