import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { onCalls, onFrames, openSession, platform, seeText, type Viewport, waitStep } from '@notrecode/web-testing'

/**
 * Dogfood 2026-12-05 d-web #8: Tab to a thread row's ⋯, Enter, Escape. The menu closed and the focus fell to `body`,
 * while the filters menu gave it back to its trigger. Escape now closes the row's menu and the focus is on that row's ⋯
 * again, so a keyboard user keeps their place in the list.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** The focused element, as a short description a failure can name. */
const activeElement = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const active = document.activeElement
      return active === null ? 'none' : `${active.tagName.toLowerCase()}${active.id === '' ? '' : `#${active.id}`}`
    }),
  )

/** Waits until the focus is on the row's ⋯ (`id`) again, and names where it is when it never comes back. */
const focusIsBack = Effect.fn('row menu focus wait')(function* (page: Page, id: string) {
  const back = yield* Effect.promise(() =>
    page
      .waitForFunction(expected => document.activeElement?.id === expected, id, { timeout: 5_000 })
      .then(
        () => true,
        () => false,
      ),
  )
  assert.isTrue(back, `the focus is back on the row's ⋯ (#${id}), not ${yield* activeElement(page)}`)
})

/** The server's answers to `threads.facts`, kept back while `holding`: the page draws a row before it knows its facts. */
const facts = { holding: false, held: new Array<() => void>() }

const holdsFacts = (page: Page) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      ws => {
        const server = ws.connectToServer()
        if (ws.protocols().includes('vite-hmr')) return
        const asked = new Set<string>()
        onCalls(ws, message => {
          const id = typeof message === 'string' && message.includes('"operation":"threads.facts"') ? /"id":"([^"]+)"/u.exec(message)?.[1] : undefined
          if (facts.holding && id !== undefined) asked.add(id)
          server.send(message)
        })
        onFrames(server, message => {
          const id = typeof message === 'string' ? [...asked].find(each => message.includes(`"id":"${each}"`)) : undefined
          if (id === undefined) return ws.send(message)
          asked.delete(id)
          // Asked while the facts were held and answered after they were let go: nobody would send a kept answer any more.
          if (!facts.holding) return ws.send(message)
          facts.held.push(() => ws.send(message))
        })
      },
    ),
  )

const sectionIs = (page: Page, threadId: string, section: string) =>
  Effect.promise(() =>
    page.waitForFunction(
      expected =>
        document.querySelector(`#threads [data-thread="${expected.threadId}"]`)?.closest('[data-section]')?.getAttribute('data-section') === expected.section,
      { threadId, section },
      { timeout: 5_000 },
    ),
  )

/** Opens the focused row's menu with Enter and waits until it takes keys. */
const opensMenu = Effect.fn('row menu open')(function* (page: Page) {
  yield* Effect.promise(() => page.keyboard.press('Enter'))
  yield* waitStep({ page, step: 'the row menu opens', locator: page.locator('#thread-row-menu [data-row-menu-item]').first() })
  yield* waitStep({ page, step: 'the row menu listens for its shortcuts', locator: page.locator('[data-menu-keys]'), state: 'attached' })
  yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.closest('#thread-row-menu') !== null, undefined, { timeout: 5_000 }))
})

describe('a thread row menu and Escape', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "Escape closes the row's ⋯ menu and gives the focus back to that ⋯, also when the row moves after a pick",
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }]))
          const page = yield* open(desktop)
          yield* Effect.promise(() => page.locator('#message-draft').click())
          yield* Effect.promise(() => page.keyboard.type('Ship the login fix'))
          yield* Effect.promise(() => page.getByRole('button', { name: 'Send', exact: true }).click())
          yield* seeText(page, '#messages', 'First answer.')
          yield* seeText(page, '#threads [data-thread]', 'Ship the login fix')
          const row = page.locator('#threads [data-thread]').filter({ hasText: 'Ship the login fix' }).first()
          const trigger = row.locator('[data-row-actions]')
          const id = (yield* Effect.promise(() => trigger.getAttribute('id'))) ?? ''
          const threadId = (yield* Effect.promise(() => row.getAttribute('data-thread'))) ?? ''
          yield* Effect.promise(() => trigger.focus())
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitStep({ page, step: 'the row menu opens', locator: page.locator('#thread-row-menu [data-row-menu-item]').first() })
          yield* waitStep({ page, step: 'the row menu listens for its shortcuts', locator: page.locator('[data-menu-keys]'), state: 'attached' })
          // The menu takes the focus on open, so the arrow keys, Enter and Escape work without a pointer.
          yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.closest('#thread-row-menu') !== null, undefined, { timeout: 5_000 }))
          yield* Effect.promise(() => page.keyboard.press('ArrowDown'))
          yield* waitStep({ page, step: 'ArrowDown highlights a row', locator: page.locator('#thread-row-menu [data-highlighted]') })
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* waitStep({ page, step: 'the row menu closes', locator: page.locator('#thread-row-menu [data-row-menu-item]').first(), state: 'detached' })
          yield* waitStep({ page, step: 'the row menu stops listening', locator: page.locator('[data-menu-keys]'), state: 'detached' })
          yield* focusIsBack(page, id)

          // Enter picks the highlighted row: the first row (Pin thread) pins the thread and closes the menu.
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitStep({ page, step: 'the row menu opens again', locator: page.locator('#thread-row-menu [data-row-menu-item]').first() })
          yield* waitStep({ page, step: 'the row menu listens for its shortcuts', locator: page.locator('[data-menu-keys]'), state: 'attached' })
          yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.closest('#thread-row-menu') !== null, undefined, { timeout: 5_000 }))
          // Home, not ArrowDown: a menu opened again before its closing ended still has its last row highlighted, and ArrowDown
          // would go on from there.
          yield* Effect.promise(() => page.keyboard.press('Home'))
          yield* waitStep({
            page,
            step: 'Home highlights Pin thread',
            locator: page.locator('#thread-row-menu [data-highlighted]', { hasText: 'Pin thread' }),
          })
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitStep({
            page,
            step: 'the row menu closes on the pick',
            locator: page.locator('#thread-row-menu [data-row-menu-item]').first(),
            state: 'detached',
          })
          yield* waitStep({ page, step: 'the row menu stops listening', locator: page.locator('[data-menu-keys]'), state: 'detached' })
          yield* Effect.promise(() =>
            page.waitForFunction(
              threadId => document.querySelector(`#threads [data-thread="${threadId}"]`)?.closest('[data-section]')?.getAttribute('data-section') === 'pinned',
              threadId,
              { timeout: 5_000 },
            ),
          )
          yield* focusIsBack(page, id)

          // The shortcut key the menu shows (P Unpin thread) runs its row while the menu is open and returns the focus.
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitStep({ page, step: 'the row menu opens for the shortcut', locator: page.locator('#thread-row-menu [data-row-menu-item]').first() })
          yield* waitStep({ page, step: 'the row menu listens for its shortcuts', locator: page.locator('[data-menu-keys]'), state: 'attached' })
          yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.closest('#thread-row-menu') !== null, undefined, { timeout: 5_000 }))
          yield* Effect.promise(() => page.keyboard.press('p'))
          yield* waitStep({
            page,
            step: 'the row menu closes on the shortcut',
            locator: page.locator('#thread-row-menu [data-row-menu-item]').first(),
            state: 'detached',
          })
          yield* Effect.promise(() =>
            page.waitForFunction(
              threadId => document.querySelector(`#threads [data-thread="${threadId}"]`)?.closest('[data-section]')?.getAttribute('data-section') !== 'pinned',
              threadId,
              { timeout: 5_000 },
            ),
          )
          yield* focusIsBack(page, id)

          // Rename's own field takes the focus and keeps it: the row's ⋯ does not take it back.
          yield* opensMenu(page)
          yield* Effect.promise(() => page.locator('#thread-row-menu [data-row-menu-item="rename"]').click())
          yield* waitStep({ page, step: 'the row menu closes on Rename', locator: page.locator('[data-menu-keys]'), state: 'detached' })
          yield* focusIsBack(page, `rename-${threadId}`)
          yield* Effect.promise(() => page.keyboard.press('Escape'))

          // A new row is pinned before its facts arrive: the menu closes and gives the focus back, and only then the row
          // moves to Pinned. Its ⋯ is drawn again there and keeps the focus.
          yield* holdsFacts(page)
          yield* Effect.promise(() => page.reload())
          yield* seeText(page, '#threads [data-thread]', 'Ship the login fix')
          facts.holding = true
          yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
          yield* Effect.promise(() => page.locator('#message-draft').click())
          yield* Effect.promise(() => page.keyboard.type('Write the release notes'))
          yield* Effect.promise(() => page.getByRole('button', { name: 'Send', exact: true }).click())
          yield* seeText(page, '#messages', 'Second answer.')
          const late = page.locator('#threads [data-thread]').filter({ hasText: 'Write the release notes' }).first()
          yield* waitStep({ page, step: 'the new row is drawn without its facts', locator: late })
          const lateId = (yield* Effect.promise(() => late.getAttribute('data-thread'))) ?? ''
          yield* Effect.promise(() => late.locator('[data-row-actions]').focus())
          yield* opensMenu(page)
          yield* Effect.promise(() => page.keyboard.press('p'))
          yield* waitStep({ page, step: 'the row menu closes on the pin', locator: page.locator('[data-menu-keys]'), state: 'detached' })
          yield* focusIsBack(page, `row-actions-${lateId}`)
          assert.isAbove(facts.held.length, 0, 'the facts of the new row are held back')
          facts.holding = false
          for (const answer of facts.held.splice(0)) answer()
          yield* sectionIs(page, lateId, 'pinned')
          yield* focusIsBack(page, `row-actions-${lateId}`)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One dev process, one Chromium page and two scripted turns.
      90_000,
    )
  })
})
