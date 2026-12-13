import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet, runsTimeline } from '@notrecode/runs'
import { Effect, Option, type Scope } from 'effect'
import { reviewsAccept, reviewsList } from '../src/index.ts'
import { messagesOf, scratch, session, startThread, untilState } from './harness.ts'

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>, timeout?: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), timeout)

/** Two runtime boots on one home plus two bounded waits: the default 10s budget does not fit, and the waits say why. */
const slow = 40_000

describe('a review held across a restart', () => {
  const restart = () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const common = { home: dirs.home, workspace: dirs.workspace, reviews: { mode: 'human' as const } }
      const held = yield* session(
        {
          ...common,
          turns: [{ toolCalls: [{ name: 'fs_write', params: { path: 'new.txt', content: 'hello\n' } }] }, { text: ['wrote new.txt'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('create new.txt')
          const run = yield* kernel.invoke(agentRun, { threadId, wait: true }).pipe(Effect.timeoutOption('10 seconds'))
          assert.isTrue(Option.isSome(run), 'the gated turn parks in a journaled wait instead of holding the process')
          yield* untilState(Option.getOrThrow(run).runId, 'waiting')
          const [review] = yield* kernel.invoke(reviewsList, { threadId, status: 'pending' })
          if (review === undefined) return yield* Effect.die('no pending review')

          return { threadId, runId: review.runId, reviewId: review.id }
        }),
      )

      // The process died with the turn parked: nothing drives it now, and the script has no turn left, so a replay that
      // called the model again would fail instead of completing.
      yield* session(
        { ...common, turns: [] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          assert.strictEqual((yield* kernel.invoke(runsGet, { runId: held.runId })).state, 'waiting', 'the restart finds the run parked')
          const accepted = yield* kernel.invoke(reviewsAccept, { reviewId: held.reviewId })
          assert.strictEqual(accepted.status, 'accepted')
          const completed = yield* untilState(held.runId, 'completed').pipe(Effect.timeoutOption('10 seconds'))
          assert.isTrue(Option.isSome(completed), 'accepting the review wakes the parked run in the process that restarted')

          const timeline = yield* kernel.invoke(runsTimeline, { runId: held.runId })
          const states = timeline.entries.filter(entry => entry.kind === 'state').map(entry => entry.name)
          assert.lengthOf(
            states.filter(state => state === 'completed'),
            1,
            `the journal records one completion, not one per process: ${states.join(' -> ')}`,
          )
          const model = timeline.entries.filter(entry => entry.kind === 'activity' && entry.name === 'step:1:model')
          assert.deepStrictEqual(
            model.map(entry => entry.attempts),
            [1],
            'the model call the review held is replayed from the journal, never made again',
          )

          const texts = (yield* messagesOf(held.threadId)).flatMap(message => message.parts.filter(part => part._tag === 'Text'))
          assert.deepStrictEqual(
            texts.map(part => (part._tag === 'Text' ? part.text : '')).filter(text => text === 'wrote new.txt'),
            ['wrote new.txt'],
            'the resumed answer lands once',
          )
          assert.strictEqual(yield* dirs.read('new.txt'), 'hello\n')
        }),
      )
    })

  live('the parked turn resumes on the same home when the review is accepted, and completes once', restart, slow)
})
