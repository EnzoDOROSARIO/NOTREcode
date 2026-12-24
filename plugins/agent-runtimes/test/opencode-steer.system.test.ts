import { assert, describe } from '@effect/vitest'
import { agentRun, agentSteer, agentSteerDeliver } from '@notrecode/agent-loop'
import { agentQueueList } from '@notrecode/agent-loop/queue'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet } from '@notrecode/runs'
import { Effect, Schedule } from 'effect'
import { detailOf, live, messagesOf, scratch, session, spawns, textOf, threadWith } from './harness.ts'

/** Waits for what another process does: a line it prints, a run it ends. */
const until = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
  read.pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: done }), Effect.timeout('15 seconds'))

/** A person writes `message` while OpenCode runs a command, presses "Send now" if asked, and the turn runs to its end. */
const steeredTurn = (input: { readonly prompt: string; readonly message: string; readonly press?: boolean }) =>
  Effect.gen(function* () {
    const dirs = yield* scratch

    return yield* session(
      { ...dirs, mode: 'opencode', keepers: true },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const threadId = yield* threadWith(input.prompt)
        const { runId } = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode' })
        yield* until(messagesOf(threadId), messages => textOf(messages).includes('the command runs'))
        const steer = yield* kernel.invoke(agentSteer, { runId, text: input.message })
        if (input.press === true) yield* kernel.invoke(agentSteerDeliver, { runId, messageId: steer.messageId ?? '' })
        const { state } = yield* until(kernel.invoke(runsGet, { runId }), run => ['completed', 'failed', 'cancelled'].includes(run.state))
        const queue = yield* kernel.invoke(agentQueueList, { threadId })

        return {
          steer,
          runId,
          state,
          reason: (yield* detailOf(runId)).reason ?? '',
          text: textOf(yield* messagesOf(threadId)),
          queued: queue.messages.map(message => message.text),
        }
      }),
    )
  })

describe.concurrent('a message sent while OpenCode works', () => {
  live(
    'moves the running command to the background and is answered by the same turn',
    () =>
      Effect.gen(function* () {
        const turn = yield* steeredTurn({ prompt: 'run the long command', message: 'how is it going' })
        assert.deepInclude(turn.steer, { runId: turn.runId, delivered: 'next-step' })
        assert.strictEqual(turn.state, 'completed', turn.reason)
        assert.include(turn.text, 'read:how is it going')
        assert.deepStrictEqual(turn.queued, [])
      }),
    spawns(3),
  )

  live(
    '"Send now" stops a command that cannot move, and the turn answers the message instead of failing',
    () =>
      Effect.gen(function* () {
        const turn = yield* steeredTurn({ prompt: 'run the long command, stuck', message: 'stop and listen', press: true })
        assert.strictEqual(turn.state, 'completed', turn.reason)
        assert.include(turn.text, 'read:stop and listen')
        assert.deepStrictEqual(turn.queued, [])
      }),
    spawns(3),
  )

  live(
    'is asked on the same session when OpenCode was leaving as it came',
    () =>
      Effect.gen(function* () {
        const turn = yield* steeredTurn({ prompt: 'run the long command, leaving', message: 'one more thing' })
        assert.strictEqual(turn.state, 'completed', turn.reason)
        assert.include(turn.text, 'prompt:one more thing session:ses-1')
        assert.deepStrictEqual(turn.queued, [])
      }),
    spawns(4),
  )

  live(
    'waits in the queue when the turn failed before it was read',
    () =>
      Effect.gen(function* () {
        const turn = yield* steeredTurn({ prompt: 'run the long command, failing', message: 'do not lose me' })
        assert.strictEqual(turn.state, 'failed')
        assert.include(turn.reason, 'the model went away')
        assert.deepStrictEqual(turn.queued, ['do not lose me'])
      }),
    spawns(3),
  )

  live(
    'OpenCode runs its turn alone when its server does not start',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { ...dirs, mode: 'opencode-no-serve', keepers: true },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('read the readme')
            const run = yield* kernel.invoke(agentRun, { threadId, agent: 'opencode', wait: true })
            assert.strictEqual(run.state, 'completed')
            assert.include(textOf(yield* messagesOf(threadId)), 'beside:false')
          }),
        )
      }),
    spawns(2),
  )
})
