import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { defaultCategories, effectiveCategories, routeFor } from '../src/categories.ts'
import type { NotificationCategory } from '../src/contracts.ts'

const category = (category: NotificationCategory): NotificationCategory => category

describe('notification categories', () => {
  it.effect('routes a kind its default category picks, with the channels and sound that category names', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(routeFor({ categories: effectiveCategories(), kind: 'needsApproval', source: null }), {
        category: 'approval',
        channels: ['desktop', 'push', 'inApp'],
        sound: 'Glass',
      })
    }),
  )

  it.effect('matches on the source kind too, and falls back to the catch-all notification category', () =>
    Effect.sync(() => {
      const categories = effectiveCategories()
      assert.deepStrictEqual(routeFor({ categories, kind: 'notification', source: { kind: 'process', id: 'dev' } }).category, 'terminal')
      assert.deepStrictEqual(routeFor({ categories, kind: 'notification', source: null }).category, 'notification')
    }),
  )

  it.effect('a configured entry with a default id replaces that default instead of adding a second one', () =>
    Effect.sync(() => {
      const categories = effectiveCategories([category({ id: 'finished', title: 'Runs done', kinds: ['finished'], channels: [], sound: null })])
      assert.strictEqual(categories.length, defaultCategories.length)
      assert.strictEqual(categories[0]?.id, 'finished')
      assert.deepStrictEqual(routeFor({ categories, kind: 'finished', source: null }), { category: 'finished', channels: [], sound: null })
    }),
  )

  it.effect('config entries come first, so a narrower one wins over the default it overlaps', () =>
    Effect.sync(() => {
      const categories = effectiveCategories([
        category({ id: 'quiet-shell', title: 'Quiet shells', kinds: ['notification'], sources: ['shell'], channels: ['inApp'], sound: null }),
      ])
      assert.deepStrictEqual(routeFor({ categories, kind: 'notification', source: { kind: 'shell', id: 'zsh' } }), {
        category: 'quiet-shell',
        channels: ['inApp'],
        sound: null,
      })
      // The default terminal category still covers the sources the configured entry does not name.
      assert.deepStrictEqual(routeFor({ categories, kind: 'notification', source: { kind: 'process', id: 'dev' } }).category, 'terminal')
    }),
  )

  it.effect('nothing matches: a silent in-app row called `other`', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(routeFor({ categories: [], kind: 'failed', source: null }), { category: 'other', channels: ['inApp'], sound: null })
    }),
  )
})
