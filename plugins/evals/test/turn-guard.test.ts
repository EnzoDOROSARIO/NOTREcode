import { assert, describe, it } from '@effect/vitest'
import { promptMicros, recordedCost, watchTurn } from '../src/turn-guard.ts'
import { Effect, Fiber, Stream } from 'effect'
import { TestClock } from 'effect/testing'

/** $10 per million output tokens: 10 µ$ a token, so 4 characters of output cost 10 µ$. */
const price = { inputPerMillion: 2_000_000, outputPerMillion: 10_000_000 }

const delta = (text: string) => JSON.stringify({ type: 'delta', seq: 1, text })

describe('the CLI turn guard', () => {
  it.effect('stops an endless stream once its priced output plus the spend so far would pass the budget', () =>
    Effect.gen(function* () {
      // 40 characters a line: 10 tokens, 100 µ$. 300 µ$ spent leaves 700 µ$: the eighth line passes it.
      const watched = yield* watchTurn({
        lines: Stream.forever(Stream.succeed(delta('x'.repeat(40)))),
        price,
        spentMicros: 300,
        budgetMicros: 1_000,
        timeoutSeconds: 60,
      })
      assert.strictEqual(watched.stopped, 'budget')
      assert.strictEqual(watched.lines.length, 8)
      assert.strictEqual(watched.outputMicros, 800)
    }),
  )

  it.effect('prices a tool call’s input, which streams when a CLI agent’s prose does not', () =>
    Effect.gen(function* () {
      const write = JSON.stringify({ type: 'tool_call', callId: 'c1', operationId: 'write', input: { path: 'a.ts', content: 'y'.repeat(4_000) } })
      const watched = yield* watchTurn({
        lines: Stream.make(JSON.stringify({ type: 'system', subtype: 'init' }), write, delta('never read')),
        price,
        spentMicros: 0,
        budgetMicros: 5_000,
        timeoutSeconds: 60,
      })
      assert.strictEqual(watched.stopped, 'budget')
      assert.strictEqual(watched.lines.length, 2)
    }),
  )

  it.effect('lets a turn under its budget end on its own, and spends the prompt first', () =>
    Effect.gen(function* () {
      const result = JSON.stringify({ type: 'result', threadId: 't1', state: 'completed', reason: null })
      const watched = yield* watchTurn({
        lines: Stream.make(delta('Done.'), result),
        price,
        spentMicros: promptMicros('p'.repeat(400), price),
        budgetMicros: 1_000,
        timeoutSeconds: 60,
      })
      assert.strictEqual(promptMicros('p'.repeat(400), price), 200)
      assert.deepStrictEqual(watched, { lines: [delta('Done.'), result], stopped: null, outputMicros: 20 })
    }),
  )

  it.effect('stops a turn whose wall time passes the limit, priced or not', () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        watchTurn({ lines: Stream.concat(Stream.make(delta('hi')), Stream.never), price: null, spentMicros: 0, budgetMicros: 1, timeoutSeconds: 30 }),
      )
      yield* TestClock.adjust('31 seconds')
      const watched = yield* Fiber.join(fiber)
      assert.strictEqual(watched.stopped, 'timeout')
      assert.deepStrictEqual(watched.lines, [delta('hi')])
    }),
  )

  it('records the guard’s own estimate, marked, when a stopped turn’s provider reported no usage', () => {
    const none = { costMicros: 0, inputTokens: 0, outputTokens: 0 }
    assert.deepStrictEqual(recordedCost({ usage: none, stopped: 'budget', estimateMicros: 1_000 }), { costMicros: 1_000, costEstimated: true })
    assert.deepStrictEqual(recordedCost({ usage: none, stopped: 'timeout', estimateMicros: 40 }), { costMicros: 40, costEstimated: true })
  })

  it('keeps the provider’s usage when it reported any, and a turn that ended on its own as reported', () => {
    const reported = { costMicros: 900, inputTokens: 10, outputTokens: 5 }
    assert.deepStrictEqual(recordedCost({ usage: reported, stopped: 'budget', estimateMicros: 1_000 }), { costMicros: 900, costEstimated: false })
    const none = { costMicros: 0, inputTokens: 0, outputTokens: 0 }
    assert.deepStrictEqual(recordedCost({ usage: none, stopped: null, estimateMicros: 1_000 }), { costMicros: 0, costEstimated: false })
  })
})
