import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

/** Per viewport, in call order: the first answer, the branch's answer, the handoff thread's answer to the brief. */
const perViewport = [{ text: ['The cookie path is wrong.'] }, { text: ['The session store works.'] }, { text: ['Picked up from the brief.'] }]
const script = JSON.stringify([...perViewport, ...perViewport])

describe('web: branches and handoff', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the header opens the branch tree; branch from here, compare with the parent, hand off to a new thread from a brief',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-branches-${name}.png`)
            const click = (selector: string) => Effect.promise(() => page.locator(selector).first().click())

            yield* fill(page, '#message-draft', `Why does login fail? (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'The cookie path is wrong.')

            yield* click('#open-branches')
            yield* seeAttached(page, '#branch-tree')
            yield* click('#branch-fork')
            yield* seeText(page, '#thread-title', '(fork)')
            yield* fill(page, '#message-draft', 'Try the session store instead.')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'The session store works.')

            yield* click('#open-branches')
            yield* seeText(page, '#branch-tree', 'fork@2')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#branch-tree li').count()), 2)
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('#branch-tree li[aria-current="true"]').innerText()).pipe(Effect.map(row => row.includes('(fork)'))),
              true,
            )
            yield* shoot('01-tree')

            yield* Effect.promise(() => page.locator('#branch-tree li[aria-current="false"]').getByRole('button', { name: 'Compare' }).click())
            yield* seeText(page, '#branch-diff', 'shared through seq 2')
            yield* seeText(page, '#branch-diff', 'Try the session store instead.')
            yield* shoot('02-compare')
            const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth))
            assert.isAtMost(overflow, viewport.width, 'the header and the sheet fit the viewport')
            yield* click('#branch-diff-close')

            yield* Effect.promise(() => page.selectOption('#handoff-mode', 'summarize'))
            yield* click('#handoff-submit')
            yield* seeText(page, '#thread-title', '(handoff)')
            yield* seeText(page, '#messages', 'Handoff: ')
            yield* seeText(page, '#messages', 'Picked up from the brief.')
            yield* click('#open-branches')
            yield* seeText(page, '#branch-tree', 'handoff@4')
            yield* shoot('03-handoff')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of three turns and clicks each.
      90_000,
    )
  })
})
