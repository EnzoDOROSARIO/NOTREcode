// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@notrecode/kernel-test/database'
import { Clock, Deferred, Effect, Layer, type Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'

/**
 * The portals status chip's timer (`ui/portals-status.js`): it asks `portals.list` again every `pollMillis`, so a close
 * or an expiry shows up without a reload, and a caller who may not read the list hides it for good instead of asking
 * again every fifteen seconds (plans/17 EUI2). `TestClock` jumps over the delay the contract fixes, so neither case
 * waits for a real timer.
 */
const services = Layer.provideMerge(temporaryDatabase('portals-poll.db'), NodeServices.layer)

const status = { slot: 'statusbar.items', id: 'portals.status', module: 'ui/portals-status.js' }

const portal = (id: string) => ({
  id,
  thread: 't1',
  owner: 'alice',
  port: 5173,
  process: 'dev',
  title: 'Web dev server',
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_028_800_000,
  closedAt: null,
  status: 'open',
})

/** What `portals.list` answers to a token without the read, as the page's transport reports it. */
const denied = { _tag: 'OperationDenied', operationId: 'portals.list', message: 'portals.list needs a grant' }

/** The chip's poll interval: the module's own `pollMillis`. */
const pollMillis = 15_000

/** One `portals.list` call, and the test clock's time when the chip made it. */
interface Read {
  readonly operation: string
  readonly at: number
}

type InvokeById = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>

const chipOf = (invokeById: InvokeById) => pluginSlots({ plugin: 'portals', folder: 'plugins/portals', modules: [status], fixtures: [], invokeById })

describe('the portals status chip’s polling', () => {
  it.effect('reads the thread again after every poll interval', () =>
    Effect.gen(function* () {
      const reads: Array<Read> = []
      const chip = yield* chipOf(operation =>
        Effect.andThen(Clock.currentTimeMillis, at => Effect.sync(() => reads.push({ operation, at })).pipe(Effect.as([portal('ptl_a')]))),
      )
      const shown = yield* chip.mount(status, { threadId: 't1' })
      yield* appeared(shown, '[data-portals-status="1"] button', '1 portal')

      yield* TestClock.adjust(pollMillis)
      assert.deepStrictEqual(
        reads.map(read => read.at),
        [0, pollMillis],
        'the first read at once, the next one a poll interval later',
      )

      yield* TestClock.adjust(pollMillis)
      assert.deepStrictEqual(
        reads.map(read => read.at),
        [0, pollMillis, pollMillis * 2],
        'and one more each interval, while the thread stays open',
      )
      assert.deepStrictEqual(
        reads.map(read => read.operation),
        ['portals.list', 'portals.list', 'portals.list'],
      )
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('a denied read hides the chip and stops asking, however long the page stays open', () =>
    Effect.gen(function* () {
      let reads = 0
      const answered = yield* Deferred.make<void>()
      const chip = yield* chipOf(() => {
        reads += 1
        return Effect.andThen(Deferred.succeed(answered, undefined), Effect.fail(denied))
      })
      const shown = yield* chip.mount(status, { threadId: 't1' })
      // The chip starts hidden, so the DOM says nothing yet: the first read's denial is the signal that it asked.
      yield* Deferred.await(answered)
      yield* appeared(shown, '[data-portals-status="hidden"]')
      assert.strictEqual(reads, 1, 'the chip asked once before it knew it may not read the list')

      // Three poll intervals: a chip that re-armed the timer on the denial would have asked three more times.
      yield* TestClock.adjust(pollMillis)
      yield* TestClock.adjust(pollMillis)
      yield* TestClock.adjust(pollMillis)
      yield* Effect.yieldNow
      assert.strictEqual(reads, 1, 'no read followed the denial')
      assert.strictEqual(shown.textContent, '', 'the chip draws nothing')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
