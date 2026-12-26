import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { Effect, Schema } from 'effect'
import { bubblifyBuiltin } from '../src/builtin.ts'
import { bubblifyPlugin } from '../src/index.ts'
import { BubblifyOptions } from '../src/settings.ts'

/**
 * Bubblify's options: `phoneChip` turns the top-of-screen project chip off where another place already chooses
 * projects on a phone (zen). The default keeps today's behaviour, and turning the chip off hides only that item.
 */

const layoutBase = definePlugin({
  id: 'layout',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const entriesOf = (loaded: ReadonlyArray<ReturnType<typeof bubblifyPlugin>>) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([layoutBase, ...loaded], {})
    return yield* kernel.invoke(uiContributions, {})
  }).pipe(Effect.scoped)

describe('bubblify’s phoneChip option', () => {
  it.effect('phoneChip: false leaves the phone chip out and keeps the bubbles and page commands', () =>
    Effect.gen(function* () {
      const entries = yield* entriesOf([bubblifyPlugin({ phoneChip: false })])
      assert.isUndefined(
        entries.find(entry => entry.id === 'bubblify.chip'),
        'no second project chooser on a phone',
      )
      assert.isDefined(entries.find(entry => entry.id === 'bubblify.bubbles'))
      assert.isDefined(entries.find(entry => entry.id === 'bubblify.apps'))
      const commands = entries.flatMap(entry => (entry._tag === 'PageCommand' ? [entry.id] : []))
      assert.include(commands, 'page.bubblify.move')
      assert.include(commands, 'page.bubblify.add')
    }),
  )

  it.effect('keeps the phone chip by default (`{}` and no options)', () =>
    Effect.gen(function* () {
      for (const loaded of [bubblifyPlugin({}), bubblifyPlugin()]) {
        const entries = yield* entriesOf([loaded])
        assert.isDefined(entries.find(entry => entry.id === 'bubblify.chip'))
      }
    }),
  )

  it.effect('the builtin hands its config to the plugin, so an installation that turns the chip off draws none', () =>
    Effect.gen(function* () {
      const loaded = yield* Effect.promise(() => bubblifyBuiltin.load({ phoneChip: false }))
      const entries = yield* entriesOf(loaded)
      assert.isUndefined(entries.find(entry => entry.id === 'bubblify.chip'))
    }),
  )

  it('describes phoneChip as an optional boolean that defaults to true', () => {
    assert.strictEqual(bubblifyBuiltin.config, BubblifyOptions)
    assert.deepStrictEqual(Schema.decodeUnknownSync(BubblifyOptions)({}), {})
    assert.deepStrictEqual(Schema.decodeUnknownSync(BubblifyOptions)({ phoneChip: false }), { phoneChip: false })
    assert.deepStrictEqual(Schema.decodeUnknownSync(BubblifyOptions)({ phoneChip: true }), { phoneChip: true })
    const document = JSON.stringify(Schema.toJsonSchemaDocument(BubblifyOptions))
    assert.include(document, 'turn off when another place chooses projects on a phone')
    assert.include(document, 'Default true')
  })
})
