import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsList } from '@notrecode/runs'
import { RunStates, runsBody } from '@notrecode/runs/contracts'
import { Deferred, Effect, FileSystem, Path, Schedule } from 'effect'
import { firstBootInSetup, live, messagesOf, scratch, session, spawns, textOf, threadWith, withSession } from './harness.ts'

const turnKind = 'agent.external.claude-code'

/**
 * Stops the first turn of a boot on one side of its body, so the order is the test's and not the host's: `start` holds
 * before the CLI is launched (its prompt is already chosen), `end` after its last answer, with the run still open.
 */
const heldFirstTurn = (side: 'start' | 'end') => {
  const reached = Deferred.makeUnsafe<void>()
  const open = Deferred.makeUnsafe<void>()
  const hold = Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(open))
  let held = false
  const plugin = definePlugin({
    id: 'test-held-first-turn',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(runsBody).around({
        name: 'hold-first-turn',
        band: 'outermost',
        wrap: next => input => {
          if (input.kind !== turnKind || held) return next(input)
          held = true
          return side === 'start' ? Effect.andThen(hold, next(input)) : Effect.tap(next(input), () => hold)
        },
      }),
    ]),
  })

  return { plugin, reached: Deferred.await(reached), open: Deferred.succeed(open, undefined) }
}

/** Sends as the composer does: the message is posted and its turn asked for, which joins the run while it is open. */
const send = (threadId: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(agentRun, { threadId, agent: 'claude-code', message: { parts: [{ _tag: 'Text', text }] } }))

const settledTurns = (threadId: string, count: number) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.invoke(runsList, { threadId, kind: turnKind, limit: 10 }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced('50 millis'),
        until: runs => runs.length >= count && runs.every(run => RunStates.isTerminal(run.state)),
      }),
      Effect.timeout('15 seconds'),
    ),
  )

firstBootInSetup()

describe('a message that arrives as a turn ends', () => {
  live(
    'is answered by a turn of its own when it lands after the last answer and before the run closes',
    () => {
      const turn = heldFirstTurn('end')
      return withSession(
        'claude',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('first task')
            const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
            yield* turn.reached
            const late = yield* send(threadId, 'sent as it ends')
            assert.deepInclude(late, { started: false, runId: first.runId }, 'the run is still open, so the message joins it')
            yield* turn.open
            assert.lengthOf(yield* settledTurns(threadId, 2), 2)
            assert.include(textOf(yield* messagesOf(threadId)), 'prompt:sent as it ends')
          }),
        { plugins: [turn.plugin] },
      )
    },
    spawns(2),
  )

  live(
    'is answered on the server when a command started the turn, left it there and is gone',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ events: { backend: 'sqlite', pollIntervalMs: 10 } }))
        const turn = heldFirstTurn('start')
        yield* session(
          { ...dirs, mode: 'claude', lifetime: { recoverRuns: true, takesRuns: true }, plugins: [turn.plugin] },
          Effect.gen(function* () {
            const threadId = yield* threadWith('first task')
            const first = yield* session(
              { ...dirs, mode: 'claude', lifetime: { submitOnly: true, recoverRuns: false, takesRuns: false } },
              Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(agentRun, { threadId, agent: 'claude-code' })),
            )
            yield* turn.reached
            const late = yield* send(threadId, 'sent while it runs')
            assert.deepInclude(late, { started: false, runId: first.runId }, 'the message joins the turn the server drives')
            yield* turn.open
            assert.lengthOf(yield* settledTurns(threadId, 2), 2)
            assert.include(textOf(yield* messagesOf(threadId)), 'prompt:sent while it runs')
          }),
        )
      }),
    spawns(3),
  )
})
