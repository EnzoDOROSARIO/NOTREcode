import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { notreCli, openSession, platform, seeAttached, seeGone, type Viewport } from './dev-session.ts'

/**
 * Opening the composer's model picker never freezes the page (owner round 13, r13-img4). A Playwright trace of the
 * open with 304 rows found no long task past 58 ms even at a 6× CPU slowdown; what read as a freeze was every open
 * wiping the catalog and showing an empty "Loading…" list until `agents.list { includeModels }` had asked each CLI
 * profile again. This keeps both: no long task over 200 ms while 300 models open and the keys and pointer move, and a
 * reopened picker that lists the last catalog at once instead of the empty list.
 */

const desktop: Viewport = { name: 'desktop', width: 1440, height: 900 }
const budget = 200

/** Long tasks from now on, in the page's own `longtask` timeline. */
const watchLongTasks = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const tasks: Array<number> = []
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) tasks.push(Math.round(entry.duration))
        document.body.dataset['longTasks'] = tasks.join(',')
      }).observe({ type: 'longtask' })
    }),
  )

const longTasks = (page: Page) =>
  Effect.promise(() => page.evaluate(() => document.body.dataset['longTasks'] ?? '')).pipe(
    Effect.map(list =>
      list
        .split(',')
        .filter(each => each !== '')
        .map(Number),
    ),
  )

describe('web: opening the model picker', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens 300 models with no long task over 200 ms, and a reopen lists the last catalog at once',
      () =>
        Effect.gen(function* () {
          const { open, home, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          // A Copilot profile whose configured catalog lists 300 ids: no CLI runs, the rows come from the setting.
          const models = Array.from({ length: 300 }, (_, index) => `model-${String(index).padStart(3, '0')}`)
          yield* notreCli(home, ['config', 'set', 'ai-accounts.enabled', 'true'])
          yield* notreCli(home, ['config', 'set', 'agent-runtimes.enabled', 'true'])
          yield* notreCli(home, ['config', 'set', 'ai-accounts.cli', JSON.stringify({ copilot: { binary: '/nonexistent/copilot', models } })])
          yield* notreCli(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'copilot-1', kind: 'copilot' })])
          const page = yield* open(desktop)
          yield* watchLongTasks(page)

          yield* Effect.promise(() => page.locator('#model-chip').click())
          yield* seeAttached(page, '#model-picker')
          yield* Effect.promise(() => page.locator('#picker-list [data-value="choice:copilot:model-299"]').waitFor({ state: 'attached', timeout: 30_000 }))
          for (let step = 0; step < 10; step += 1) yield* Effect.promise(() => page.keyboard.press('ArrowDown'))
          for (let index = 0; index < 10; index += 1) yield* Effect.promise(() => page.locator('#picker-list [data-value]').nth(index).hover())
          const opening = yield* longTasks(page)
          assert.isAtMost(Math.max(0, ...opening), budget, `no long task over ${budget} ms while it opens (${opening.join(', ')})`)
          yield* paths.shoot(page, 'accounts-r13/picker-300-models-desktop.png')

          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* seeGone(page, '#model-picker')
          // From the reopen on: did the empty list ever show?
          yield* Effect.promise(() =>
            page.evaluate(() => {
              new MutationObserver(() => {
                if (document.querySelector('#picker-empty') !== null) document.body.dataset['emptyShown'] = 'true'
              }).observe(document.body, { subtree: true, childList: true })
            }),
          )
          yield* Effect.promise(() => page.locator('#model-chip').click())
          yield* Effect.promise(() => page.locator('#picker-list [data-value="choice:copilot:model-299"]').waitFor({ state: 'attached', timeout: 30_000 }))
          assert.isUndefined(
            yield* Effect.promise(() => page.evaluate(() => document.body.dataset['emptyShown'])),
            'a reopen shows the last rows, never an empty Loading list',
          )
          assert.isAtMost(Math.max(0, ...(yield* longTasks(page))), budget)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and four CLI config writes.
      120_000,
    )
  })
})
