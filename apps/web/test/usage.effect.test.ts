// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LoadUsage, UsageEvents, UsageMessage, UsageNoDeps } from '../src/web/views/usage-component.ts'

const group = { key: 't1', calls: 3, inputTokens: 1200, outputTokens: 300, cachedTokens: 0, cacheWriteTokens: 0, costMicros: 42_000, estimatedCalls: 0 }
const startThread = HtmlLocator.role('button', { name: 'Start a thread' })

describe('Usage on Effect UI', () => {
  it.effect('scene: with no call recorded it offers Start a thread, which tells the shell', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      s.resolve(LoadUsage, UsageMessage.SucceededLoadUsage({ byThread: [], byModel: [], titles: {} }))
        .expect(Locator.text('No model calls recorded per thread yet.'))
        .toExist()
        .click(startThread)
        .emitted(UsageEvents.RequestedNewThread())
    }),
  )

  it.effect('scene: a row names its thread from the titles and the button goes away', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      s.resolve(
        LoadUsage,
        UsageMessage.SucceededLoadUsage({ byThread: [group], byModel: [{ ...group, key: 'scripted/default' }], titles: { t1: 'Fix the watcher' } }),
      )
        .expect(HtmlLocator.role('rowheader', { name: 'Fix the watcher' }))
        .toExist()
        .expect(Locator.text('3 · 1.5k · $0.0420'))
        .toExist()
        .expect(startThread)
        .toBeAbsent()
    }),
  )

  it.effect('scene: a failed read shows why as an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      s.resolve(LoadUsage, UsageMessage.FailedLoadUsage({ message: 'Disconnected: retry' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('Disconnected: retry')
    }),
  )

  it.effect('story: a finished turn reads the report again', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(UsageNoDeps, {})
      assert.deepStrictEqual(s.subscriptions, ['turns'])
      s.resolve(LoadUsage, UsageMessage.SucceededLoadUsage({ byThread: [], byModel: [], titles: {} }))
      s.send(UsageMessage.TurnFinished()).expectExact(LoadUsage)
      s.resolve(LoadUsage, UsageMessage.SucceededLoadUsage({ byThread: [group], byModel: [], titles: {} }))
      assert.strictEqual(s.model.byThread.length, 1)
    }),
  )
})
