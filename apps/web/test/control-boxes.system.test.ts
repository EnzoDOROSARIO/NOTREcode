import { assert, describe, it } from '@effect/vitest'
import { jj } from '@notrecode/kernel-test/child'
import { pageTools } from '@notrecode/webmcp/driver'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import {
  desktop,
  DevSession,
  fill,
  listOption,
  openThreads,
  pairedTools,
  paletteRow,
  phone,
  press,
  seeAttached,
  seeText,
  seeVisible,
  SessionLayer,
} from '@notrecode/web-testing'
import { areTouchTargets, boxOf, door, everyClaim, isSquareTarget } from './fixtures/boxes.ts'

/**
 * What only a real browser draws of controls whose content is checked in the test process (`thread-list`,
 * `thread-row-actions`, `agent-presets`, `page-actions`, `project-picker`, and the plugins' `accounts-panel` and
 * `new-thread-start-folder`; Settings has `settings-boxes`): a row that keeps its height while it is renamed, 44 px
 * targets, sheets as wide as the phone, a menu whose rows stay under the pointer, and a page that fetches no WebMCP code
 * once the plugin is off. One session holds them all; each case opens its own pages and closes them, and `everyClaim`
 * names each claim that broke.
 */

/** A thread's own address, drawn: the layout has restored its panels. */
const laidOut = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 20_000 }))

/** The button that opens the agent menu. */
const trigger = '[data-thread-tools]:not([disabled])'

const closing = (page: Page) => Effect.promise(() => page.close())

/** Reads after the popover placed itself, which it does a frame after its size changes. */
const placedTop = (page: Page, selector: string) =>
  Effect.promise(async () => {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    return (await page.locator(selector).boundingBox())?.y ?? Number.NaN
  })

/** A repository with `main` on its base: where a new thread runs is offered only for one. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-control-boxes-' })
  yield* jj({ args: ['git', 'init'], cwd: project })
  yield* fs.writeFileString(path.join(project, 'README.md'), 'base\n')
  yield* jj({ args: ['describe', '-m', 'base'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
  yield* jj({ args: ['new'], cwd: project })

  return project
})

const script = JSON.stringify(Array.from({ length: 4 }, () => ({ text: ['Done.'] })))

describe('web: the boxes of controls checked in process', () => {
  it.layer(SessionLayer({ script }), { excludeTestServices: true, timeout: '90 seconds' })(it => {
    it.effect(
      'a thread row keeps its height while it is renamed; on a phone it draws no ⋯ and the list’s controls are 44 px targets',
      () =>
        Effect.gen(function* () {
          const { open } = yield* DevSession
          const page = yield* open(desktop)
          yield* laidOut(page)
          yield* fill(page, '#message-draft', 'Boxes thread')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Done.')
          const row = '#threads [data-thread]'
          yield* seeText(page, row, 'Boxes thread')
          const before = (yield* boxOf(page, row)).height
          yield* press(page, `${row} button[id^="select-"]`, 'F2')
          yield* seeVisible(page, '#threads input[aria-label^="Rename "]')
          const renaming = (yield* boxOf(page, row)).height
          yield* closing(page)

          const small = yield* open(phone)
          yield* openThreads(small, phone)
          yield* seeVisible(small, row)
          const isDrawn = (selector: string) => Effect.promise(() => small.locator(selector).first().isVisible())
          yield* seeVisible(small, '#phone-nav-new')
          const claims = {
            'the row does not grow while it is renamed': yield* Effect.exit(Effect.sync(() => assert.strictEqual(renaming, before))),
            'no ⋯ on a phone row': yield* Effect.exit(Effect.map(isDrawn(`${row} [data-row-actions] > span`), drawn => assert.isFalse(drawn))),
            // New is the bar's floating button on a phone, so the head draws no second one.
            'the head hides its New': yield* Effect.exit(Effect.map(isDrawn('#new-thread'), drawn => assert.isFalse(drawn))),
            'Filters is a target': yield* Effect.exit(areTouchTargets(small, '#thread-filters')),
            'Display is a target': yield* Effect.exit(areTouchTargets(small, '#thread-display')),
          }
          // The label around the box is what a thumb hits, and it holds the checkbox.
          yield* listOption(small, 'select')
          yield* everyClaim({
            ...claims,
            'the checkbox’s label is a target': isSquareTarget(small, '#threads [data-pick]'),
            'the label holds the checkbox': Effect.promise(() => small.locator('#threads [data-pick]').first().getByRole('checkbox').count()).pipe(
              Effect.map(count => assert.strictEqual(count, 1)),
            ),
          })
          yield* closing(small)
        }),
      30_000,
    )

    it.effect(
      'Check again moves nothing in the AI accounts panel, and an account row is a 44 px target on a phone',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          yield* invoke('accounts.add', { id: 'copilot-boxes', kind: 'copilot', displayName: 'Copilot' })
          // The first check, asked here: the page's own is the status bar's, once at its mount. The press below is the second.
          yield* invoke('accounts.status', { account: 'copilot-boxes' })
          const page = yield* open(desktop)
          yield* paletteRow({ page, query: 'Open AI accounts', value: 'action:panel.open:ai-accounts' })
          yield* seeVisible(page, '[data-account-open="copilot-boxes"]')
          yield* Effect.promise(() => page.locator('[data-account-open="copilot-boxes"]').click())
          yield* seeVisible(page, '[data-detail-head="copilot-boxes"] [data-status="Unconfirmed"]')
          // Every place the column starts at from the press on: a line that shows only while it checks would push it too.
          yield* Effect.promise(() =>
            page.evaluate(() => {
              const column = document.querySelector('[data-column="detail"]')
              const head = document.querySelector('[data-detail-head="copilot-boxes"]')
              if (column === null || head === null) return
              const read = () => {
                const at = `${head.querySelector('[data-status]')?.getAttribute('data-status') ?? ''}@${Math.round(column.getBoundingClientRect().top)}`
                const seen = (document.body.dataset['seen'] ?? '').split('|').filter(entry => entry !== '')
                if (seen.at(-1) !== at) document.body.dataset['seen'] = [...seen, at].join('|')
              }
              read()
              new MutationObserver(read).observe(head, { subtree: true, childList: true, attributes: true, characterData: true })
            }),
          )
          yield* Effect.promise(() => page.locator('[data-header-menu]').click())
          yield* Effect.promise(() => page.locator('[data-panel-menu] [data-menu-item="check"]').click())
          yield* Effect.promise(() =>
            page.waitForFunction(() => /Checking…@\d+\|Unconfirmed/u.test(document.body.dataset['seen'] ?? ''), undefined, { timeout: 20_000 }),
          )
          const seen = (yield* Effect.promise(() => page.evaluate(() => document.body.dataset['seen'] ?? ''))).split('|')
          yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
          yield* Effect.promise(() => page.locator('[data-panel-back]').click())
          yield* everyClaim({
            'no line pushes the panel down': Effect.sync(() => assert.strictEqual(new Set(seen.map(entry => entry.split('@')[1])).size, 1, seen.join(' '))),
            'the account row is a target': areTouchTargets(page, '[data-account-open="copilot-boxes"]'),
          })
          yield* closing(page)
        }),
      30_000,
    )

    it.effect(
      'a phone draws the folder and where-to-run menus as sheets as wide as the screen, with 44 px rows',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          const project = yield* makeProject
          yield* invoke('projects.add', { path: project })
          const page = yield* open(phone)
          const row = '[data-part="start-bar-row"]'
          const spansThePhone = (selector: string) =>
            Effect.gen(function* () {
              const box = yield* boxOf(page, selector)
              assert.approximately(box.x, 0, 1, `${selector} starts at the screen’s left edge`)
              assert.approximately(box.x + box.width, phone.width, 1, `${selector} ends at its right edge`)
            })
          yield* seeVisible(page, `${row} [data-project-chip]`)
          yield* Effect.promise(() => page.locator(`${row} [data-project-chip]`).tap())
          const pick = `[data-folder-option^="pick:"][data-folder-option$="${project.slice(project.lastIndexOf('/'))}"]`
          yield* seeVisible(page, pick)
          const folderSheet = yield* Effect.exit(spansThePhone('[data-project-picker="choose"]'))
          yield* Effect.promise(() => page.locator(pick).tap())
          yield* seeVisible(page, `${row} button[data-start-where]`)
          yield* Effect.promise(() => page.locator(`${row} button[data-start-where]`).tap())
          yield* everyClaim({
            'the folder sheet': folderSheet,
            'the where-to-run sheet': spansThePhone('#thread-start-where-popup'),
            'the where-to-run rows': areTouchTargets(page, '[data-where-option="mode:folder"]'),
          })
          yield* closing(page)
        }).pipe(Effect.scoped),
      30_000,
    )

    it.effect(
      'the agent menu tints its tile, hugs a one-line brief, and opens from a 44 px target on a phone',
      () =>
        Effect.gen(function* () {
          const { open } = yield* DevSession
          const first = yield* open(desktop)
          yield* seeVisible(first, trigger)
          const tint = yield* Effect.promise(() =>
            first
              .locator('[data-agent-glyph]')
              .first()
              .evaluate(element => getComputedStyle(element).backgroundColor),
          )
          // The details hug the shown row: a one-line brief reserves no empty three-line block (94 px).
          yield* Effect.promise(() => first.locator(trigger).click())
          yield* seeVisible(first, '[data-agent-option="reviewer"]')
          yield* placedTop(first, '[data-agent-option="default"]')
          const detail = yield* boxOf(first, '[data-agent-detail]')
          const small = yield* open(phone)
          yield* everyClaim({
            'the tile is tinted, never a colourless outline': Effect.sync(() => assert.notStrictEqual(tint, 'rgba(0, 0, 0, 0)')),
            'the default profile’s one-line brief and policy fit one tight block': Effect.sync(() => assert.isAtMost(detail.height, 64)),
            'a thumb can open it': isSquareTarget(small, trigger),
          })
          yield* closing(small)
          yield* closing(first)
        }),
      30_000,
    )

    // Owner 2026-12-13 (video): the pointer resting on the line between two rows flickered the menu. The menu hangs above
    // its trigger, so a taller brief under the pointer pushed every row up, the row under the still pointer changed to
    // one with a shorter brief, the rows dropped back, and so on. The details area keeps the height of the tallest brief.
    it.effect(
      'the agent menu’s rows stay put between agents with short and long briefs',
      () =>
        Effect.gen(function* () {
          const { open } = yield* DevSession
          const first = yield* open(desktop)
          // An agent is saved only with a model: this session's turns run on the scripted provider's.
          const call = yield* door(first)
          yield* call('agents.save', {
            create: true,
            agent: {
              handle: 'wordy',
              name: 'Wordy',
              model: 'scripted/default',
              description: 'A brief long enough to wrap onto a second line in the agent menu details. '.repeat(2),
            },
          })
          yield* closing(first)

          const page = yield* open(desktop)
          yield* seeVisible(page, trigger)
          yield* Effect.promise(() => page.locator(trigger).click())
          yield* seeVisible(page, '[data-agent-option="wordy"]')
          yield* Effect.promise(() => page.locator('[data-agent-option="default"]').hover())
          yield* seeText(page, '[data-agent-detail="default"]', 'All tools')
          const before = yield* placedTop(page, '[data-agent-option="default"]')
          yield* Effect.promise(() => page.locator('[data-agent-option="wordy"]').hover())
          yield* seeAttached(page, '[data-agent-detail="wordy"]')
          assert.strictEqual(yield* placedTop(page, '[data-agent-option="default"]'), before, 'a longer brief under the pointer never moves the rows')
          yield* closing(page)
        }),
      30_000,
    )

    // Last: it turns a plugin off for the whole session.
    it.effect(
      'a browser without WebMCP gets the polyfill it opted into once paired, and with the plugin off loads neither it nor the bridge',
      () =>
        Effect.gen(function* () {
          const { open, invoke } = yield* DevSession
          const page = yield* open(desktop)
          const bridge: Array<string> = []
          page.on('request', request => {
            if (/\/(page-agent|polyfill)[^/]*\.(js|ts)/u.test(request.url())) bridge.push(request.url())
          })
          const hasContext = () => Effect.promise(() => page.evaluate(() => 'modelContext' in document))
          const reload = Effect.promise(() => page.reload()).pipe(Effect.andThen(seeAttached(page, '#connection[data-status="connected"]')))
          assert.isFalse(yield* hasContext(), 'this Chromium has no WebMCP')
          yield* Effect.promise(() => page.evaluate(() => localStorage.setItem('notrecode.webmcp.polyfill', 'mcp-b')))
          yield* reload
          assert.isFalse(yield* hasContext(), 'the page’s tools stay off until a trusted pairing')
          const paired = yield* pairedTools(page, desktop)
          yield* paired.list
          yield* Effect.promise(() => pageTools(page).ready(['page.state'], { timeoutMillis: 10_000 }))
          assert.isTrue((yield* Effect.promise(() => pageTools(page).call('page.state'))).isError, 'the page’s own registry cannot authenticate a caller')
          assert.isAbove(bridge.length, 0, 'the bridge and the polyfill came as files of their own')

          yield* invoke('plugins.disable', { id: 'webmcp' })
          bridge.length = 0
          yield* reload
          yield* laidOut(page)
          assert.isFalse(yield* hasContext(), 'the polyfill is not installed')
          assert.deepStrictEqual(bridge, [], 'the bridge and the polyfill are not fetched')
          yield* closing(page)
        }),
      30_000,
    )

    it.effect('no case left an error on a page', () =>
      Effect.gen(function* () {
        const { pageErrors } = yield* DevSession
        assert.deepStrictEqual(pageErrors, [])
      }),
    )
  })
})
