// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit, Option, Schema } from 'effect'
import { IslandParams } from '@notrecode/web-plugin'
import { ThreadId, islandParams } from '@notrecode/web-plugin/island-params'
import { LoadThreadDiff, ReviewMessage, ReviewNoDeps, reviewUrl } from '@notrecode/reviews/ui/review'

/**
 * A panel's parameters are decoded once, by the island's own Schema (`islandParams`): a panel the host drew without its
 * `threadId` refuses with a hint naming that parameter, instead of reading `''` and asking the kernel about a thread that
 * does not exist. The Review panel is the one proved here — the params it reads, and the one line it draws when refused.
 *
 * A command's implementation is not runnable in a scene (a scene settles it with `resolve`), so the panel's refusal is
 * proved by the parameters it decodes and the message its load maps a refusal to.
 */

/** The parameters the Review island reads: the thread whose change set it shows. */
const ThreadParams = Schema.Struct({ threadId: ThreadId })

/** The failure an effect ended with: the panel's refusal is a typed one, so its hint is text this test reads. */
const failureOf = <A, E>(effect: Effect.Effect<A, E>): E => Option.getOrThrow(Exit.findErrorOption(Effect.runSync(Effect.exit(effect))))

describe('island panel params', () => {
  it('decodes the parameters the island named, as the host hands them over', () => {
    const params = { threadId: 't1' }
    assert.strictEqual(Effect.runSync(islandParams(ThreadParams).pipe(Effect.provideService(IslandParams, IslandParams.of(params)))).threadId, 't1')
  })

  it.effect('an island opened without its thread param refuses with a hint naming it', () =>
    Effect.sync(() => {
      const refusal = failureOf(islandParams(ThreadParams).pipe(Effect.provideService(IslandParams, IslandParams.of({}))))
      assert.strictEqual(refusal._tag, 'notrecode/web/IslandParamsInvalid')
      assert.strictEqual(refusal.param, 'threadId')
      assert.include(refusal.message, 'threadId')
      assert.include(refusal.hint, 'threadId')
    }),
  )

  it.effect('the refused panel draws that one line, and no panel body behind it', () =>
    Effect.gen(function* () {
      const hint = 'Open this panel from the view that names its threadId: a panel opened on its own has no threadId to read.'
      const s = (yield* HtmlScene.make(ReviewNoDeps, {})).resolve(reviewUrl.reading, reviewUrl.defaults)
      s.resolve(LoadThreadDiff, ReviewMessage.Refused({ hint }))
        .expect(Locator.attr('data-review-note', 'no-thread'))
        .toHaveText(hint)
        .expect(Locator.attr('data-review-body'))
        .toBeAbsent()
    }),
  )
})
