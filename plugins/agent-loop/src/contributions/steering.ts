import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsCancel, runsGet } from '@notrecode/runs/contracts'
import { messagesSend } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { agentInterrupt, agentRun, agentSteer } from '../contracts.ts'
import { activeStates, runErrorTags, runsFailure } from './run-common.ts'
import type { ContributionDomain } from './sources.ts'
import { Turns } from './turns.ts'

/**
 * The turn in flight, steered or stopped: a message the running turn reads at its next step (or at once), and the stop
 * that completes the turn's abort handle.
 */
export const steeringDomain: ContributionDomain = {
  file: 'steering.ts',
  order: 8,
  build: sources =>
    Effect.succeed([
      contribute(agentSteer).impl({
        name: 'native',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const { detail, turn } = yield* Turns.loadTurn(input.runId)
            const mode = input.mode ?? 'next-step'
            const message = yield* kernel.invoke(messagesSend, { thread: turn.threadId, parts: [{ _tag: 'Text', text: input.text }] })
            const sent = { messageSeq: message.seq, messageId: message.id, mode }
            // Queued before any turn can read it, so the turn that does always reports it delivered.
            yield* sources.steering.queue({ runId: detail.runId, threadId: turn.threadId, messageId: message.id, seq: message.seq, mode })
            const state = (yield* kernel.invoke(runsGet, { runId: detail.runId })).state
            if (activeStates.some(candidate => candidate === state)) return { runId: detail.runId, ...sent, delivered: 'next-step' as const }
            // A new turn on the same agent and the thread's route (council 2026-12-15): a model the last turn was named
            // is the thread's route already (sticky), and a pick made since wins over it.
            const started = yield* kernel.invoke(agentRun, { threadId: turn.threadId, agent: turn.agent })

            return {
              runId: started.runId,
              ...sent,
              delivered: started.runId === detail.runId ? ('next-step' as const) : ('new-run' as const),
            }
          }).pipe(Effect.catchTag(runErrorTags, runsFailure)),
      }),
      contribute(agentInterrupt).impl({
        name: 'native',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* Turns.loadTurn(input.runId)
            const cancel = { runId: input.runId, force: input.force === true }
            const cancelled = yield* kernel.invoke(runsCancel, input.reason === undefined ? cancel : { ...cancel, reason: input.reason })

            return { runId: input.runId, state: cancelled.run.state }
          }).pipe(Effect.catchTag(runErrorTags, runsFailure)),
      }),
    ]),
}
