import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { desktop, fill, git, openSession, phone, platform, press, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The sizes and places of menus, sheets and the goal row, whose content is checked in the test process (`slash-skills`,
 * `inbox-popover`, `route-chip`, `new-thread-start` and `goals`): only a real browser lays them out, cuts a line or opens
 * a file picker. One session holds them all. On a desk: the slash menu sits on the composer card, File opens the
 * browser's picker, the inbox opens beside the rail, and a cut objective reads whole under the pointer. On a phone: the
 * slash menu follows the card, the routes and the Where menu are sheets of 44 px rows, the goal's actions are 44 px
 * targets and a tap unfolds its objective.
 */

const menu = '[role="listbox"][aria-label="Mentions and commands"]'
const row = '[data-part="start-bar-row"]'
const objective = '[data-goal-part="objective"]'
const long =
  'Ship the release notes and the changelog for 0.4: every plugin that changed since 0.3, the migration notes for the renamed settings, and a checked link for each landed change'

const Created = Schema.Struct({ id: Schema.String })

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

const boxOf = (page: Page, selector: string) =>
  Effect.gen(function* () {
    yield* seeVisible(page, selector, 30_000)
    const box = yield* Effect.promise(() => page.locator(selector).first().boundingBox())

    return box ?? (yield* Effect.die(new Error(`${selector} has no box`)))
  })

const isTall = (page: Page, selector: string, least: number) =>
  Effect.map(boxOf(page, selector), box => assert.isAtLeast(box.height, least, `${selector} is thumb-sized`))

/** The list sits on the card, as wide as it, and follows it while the page above settles. */
const slashMenuSitsOnTheCard = (page: Page) =>
  Effect.gen(function* () {
    yield* fill(page, '#message-draft', '/')
    yield* seeText(page, menu, '/file')
    yield* Effect.promise(() =>
      page.waitForFunction(
        selector => {
          const card = document.querySelector('[data-part="composer-card"]')?.getBoundingClientRect()
          const list = document.querySelector(selector)?.getBoundingClientRect()
          return card !== undefined && list !== undefined && Math.abs(card.width - list.width) <= 2 && Math.abs(list.bottom - card.top) <= 8
        },
        menu,
        { timeout: 5_000 },
      ),
    )
    yield* fill(page, '#message-draft', '')
    yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 5_000 }))
  })

/** The objective's height, and whether its one line cuts it. */
const drawnObjective = (page: Page) =>
  Effect.promise(() =>
    page.locator(objective).evaluate(element => ({ height: element.getBoundingClientRect().height, cut: element.scrollWidth > element.clientWidth + 1 })),
  )

const openGoal = (page: Page, viewport: Viewport, thread: string) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.goto(`${new URL(page.url()).origin}/?thread=${thread}`))
    yield* seeAttached(page, '#connection[data-status="connected"]')
    yield* seeText(page, objective, long)
    assert.isTrue((yield* drawnObjective(page)).cut, `the ${viewport.name} cuts the objective to one line`)
  })

describe('web: the boxes of menus checked in process', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'menus sit on their control, a cut objective reads whole, and a phone gets sheets of 44 px rows',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = path.join(yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-menu-boxes-' })), 'app')
          yield* fs.makeDirectory(project)
          yield* git(project, 'init', '--quiet', '--initial-branch=main')
          yield* git(project, 'commit', '--quiet', '--allow-empty', '-m', 'docs: the readme')
          yield* git(project, 'branch', 'release')

          const { open, invoke, pageErrors } = yield* openSession(JSON.stringify([{ text: ['First answer.'] }]), { lastFolder: '' })
          const page = yield* open(desktop)
          yield* invoke('projects.add', { path: project })

          yield* slashMenuSitsOnTheCard(page)
          yield* clickOn(page, '[data-context-island="plus"] button')
          yield* seeText(page, menu, 'File/file')
          const chooser = page.waitForEvent('filechooser', { timeout: 10_000 })
          yield* Effect.promise(() => page.locator(`${menu} [data-mention="command"]`, { hasText: '/file' }).click())
          yield* Effect.promise(() => chooser)

          // A turn, so the thread has a route to list and the inbox a row to draw.
          yield* fill(page, '#message-draft', 'One')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'First answer.')
          const answered = page.url()
          yield* clickOn(page, '[data-rail-foot] #open-notifications')
          const inbox = yield* boxOf(page, '[data-inbox-popover]')
          assert.isAtLeast(inbox.x, 60, 'the inbox opens beside the rail, not over it')
          assert.isAtMost(inbox.y + inbox.height, desktop.height, 'the inbox stays inside the window')

          const { id: thread } = Schema.decodeUnknownSync(Created)(yield* invoke('threads.create', { title: 'Release' }))
          const goal = Schema.decodeUnknownSync(Created)(yield* invoke('goals.create', { threadId: thread, objective: long, maxRounds: 5, start: false }))
          yield* invoke('goals.pause', { id: goal.id })
          yield* openGoal(page, desktop, thread)
          yield* Effect.promise(() => page.locator(objective).hover())
          yield* seeText(page, '[data-shell-tip]', long)
          yield* Effect.promise(() => page.close())

          const small = yield* open(phone)
          yield* slashMenuSitsOnTheCard(small)
          yield* clickOn(small, `${row} [data-project-chip]`)
          yield* clickOn(small, `[data-folder-option="pick:${project}"]`)
          yield* clickOn(small, `${row} button[data-start-where]`)
          yield* isTall(small, '[data-where-option="base:release"]', 44)
          yield* isTall(small, '[data-where-refs="remote"]', 40)

          yield* Effect.promise(() => small.goto(answered))
          yield* clickOn(small, '[data-route-sheet-trigger]')
          yield* isTall(small, '[data-route-sheet-row="0"]', 44)
          const sheet = yield* boxOf(small, '[data-route-sheet]')
          assert.isAtLeast(Math.round(sheet.y + sheet.height), phone.height - 1, 'the sheet rises from the bottom edge')
          assert.strictEqual(Math.round(sheet.width), phone.width, 'the sheet spans the phone')

          yield* openGoal(small, phone, thread)
          yield* clickOn(small, '[data-goal-action="fold"]')
          for (const action of ['edit', 'stop', 'resume']) {
            const target = yield* boxOf(small, `[data-goal-action="${action}"]`)
            assert.isAtLeast(target.width, 44, `${action} is a 44 px target on a phone`)
            assert.isAtLeast(target.height, 44, `${action} is a 44 px target on a phone`)
          }
          // A phone has a finger, not a mouse: a tap focuses the objective, which unfolds it in place and reads it whole.
          const folded = yield* drawnObjective(small)
          yield* clickOn(small, objective)
          const unfolded = yield* drawnObjective(small)
          assert.isAbove(unfolded.height, folded.height, 'a tap unfolds the objective in place')
          assert.isFalse(unfolded.cut, 'the tap reads the objective whole')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Five menus at two sizes in one real browser session, with one turn.
      180_000,
    )
  })
})
