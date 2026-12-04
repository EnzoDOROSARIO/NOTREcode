import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { Created, panelsOf, stateOf } from './all-kinds-session.ts'
import { openSession, platform, seeVisible, type Viewport, webmcpBrowser } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'

/**
 * The polish round the owner approved on 2026-12-04 (R13-N), one case per item, on the real dev app. Screenshots under
 * `apps/web/artifacts/polish-r13/` with `MAOCODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const artifacts = (paths: { readonly artifacts: string }) =>
  Effect.flatMap(FileSystem.FileSystem, fs => fs.makeDirectory(`${paths.artifacts}/polish-r13`, { recursive: true }))

/** Where each cell of one tool row is drawn, relative to the others. */
const toolCells = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.locator(selector).evaluate(row =>
      [...row.querySelectorAll(':scope > [role="cell"]')].map(cell => {
        const box = cell.getBoundingClientRect()
        return { top: box.top, bottom: box.bottom, left: box.left, right: box.right }
      }),
    ),
  )

/**
 * The phone switcher's tabs cut by its edge, at the strip's start and once scrolled to its end: a tab is either whole
 * inside the strip or not drawn in it at all.
 */
const cutTabs = (page: Page) =>
  Effect.promise(() =>
    page.locator('[data-wb-switcher] [role="tablist"]').evaluate(list => {
      const cut = (where: string) => {
        const edge = list.getBoundingClientRect()
        return [...list.querySelectorAll('[data-wb-switch]')].flatMap(tab => {
          const box = tab.getBoundingClientRect()
          const overlaps = box.right > edge.left && box.left < edge.right && box.bottom > edge.top && box.top < edge.bottom
          const whole = box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5 && box.top >= edge.top - 0.5 && box.bottom <= edge.bottom + 0.5
          return overlaps && !whole
            ? [
                `${where}: ${tab.getAttribute('data-wb-switch') ?? ''} (${Math.round(box.left)}–${Math.round(box.right)} in ${Math.round(edge.left)}–${Math.round(edge.right)})`,
              ]
            : []
        })
      }
      list.scrollLeft = 0
      const start = cut('start')
      list.scrollLeft = list.scrollWidth
      const end = cut('end')
      list.scrollLeft = 0
      return [...start, ...end]
    }),
  )

/** Tabs from the top of the page to the composer, and names every first-run control the walk stopped on before it. */
const cardStopsBeforeComposer = (page: Page) =>
  Effect.promise(async () => {
    await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined))
    const stops: Array<string> = []
    for (let step = 0; step < 80; step += 1) {
      await page.keyboard.press('Tab')
      const at = await page.evaluate(() => {
        const active = document.activeElement
        return {
          composer: active?.closest('#message-draft, [id$="message-draft"]') !== null,
          card: active?.closest('#onboarding') !== null,
          id: active?.id ?? '',
        }
      })
      if (at.composer) return { reached: true, stops }
      if (at.card) stops.push(at.id)
    }
    return { reached: false, stops }
  })

describe('web: R13-N polish', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the agent toolkit docked in a sidebar stacks each tool row: the chips under the name, the description under them',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), { browserArgs: webmcpBrowser })
          yield* artifacts(paths)
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            const { call, request } = yield* pairedTools(page, viewport)
            const threadId = Schema.decodeUnknownSync(Created)((yield* request('threads.create', { title: 'Toolkit' })).body).id
            const opened = yield* call('page.layout.open', { kind: 'agent-toolkit', params: { threadId }, to: { _tag: 'Dock', side: 'right', index: 0 } })
            const panel = panelsOf(stateOf(opened)).find(candidate => candidate.kind === 'agent-toolkit')
            assert.isDefined(panel)
            yield* call('page.layout.activate', { panel: panel?.id ?? '' })
            const row = `[data-wb-body="${panel?.id ?? ''}"] [data-toolkit-tool="demo_write"]`
            yield* seeVisible(page, row, 30_000)
            const [name, source, description] = yield* toolCells(page, row)
            assert.isDefined(name)
            assert.isDefined(source)
            assert.isDefined(description)
            assert.isAtLeast(source?.top ?? 0, (name?.bottom ?? 0) - 1, `${viewport.name}: the chips sit under the name, not beside it`)
            assert.isAtLeast(description?.top ?? 0, (source?.bottom ?? 0) - 1, `${viewport.name}: the description sits under the chips`)
            yield* paths.shoot(page, `polish-r13/toolkit-docked-${viewport.name}.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'the page reported no error')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then opens the panel at two viewports.
      240_000,
    )

    it.effect(
      'a crowded phone switcher draws whole tabs only, the shown one always among them',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), { browserArgs: webmcpBrowser })
          yield* artifacts(paths)
          const page = yield* open(phone)
          const { call } = yield* pairedTools(page, phone)
          const kinds = stateOf(yield* call('page.state')).kinds.filter(kind => kind.instanceKey === null && kind.params.length === 0 && kind.id !== 'thread')
          for (const kind of kinds.slice(0, 7)) yield* call('page.layout.open', { kind: kind.id })
          const panels = panelsOf(stateOf(yield* call('page.state')))
          assert.isAtLeast(panels.length, 8, 'enough panels to crowd the strip')
          yield* seeVisible(page, '[data-wb-switcher] [data-wb-switch][aria-selected="true"]')
          assert.deepStrictEqual(yield* cutTabs(page), [], 'no tab is cut at either edge')
          yield* paths.shoot(page, 'polish-r13/phone-strip-crowded-phone.png')
          // The first panel shown: the strip still holds it whole.
          yield* call('page.layout.activate', { panel: panels[0]?.id ?? '' })
          yield* seeVisible(page, `[data-wb-switch="${panels[0]?.id ?? ''}"][aria-selected="true"]`)
          assert.deepStrictEqual(yield* cutTabs(page), [], 'no tab is cut with the first panel shown')
          const shownInside = yield* Effect.promise(() =>
            page.locator('[data-wb-switcher] [role="tablist"]').evaluate(list => {
              const shown = list.querySelector('[aria-selected="true"]')?.getBoundingClientRect()
              const edge = list.getBoundingClientRect()
              return shown !== undefined && shown.left >= edge.left - 0.5 && shown.right <= edge.right + 0.5 && shown.top >= edge.top - 0.5
            }),
          )
          assert.isTrue(shownInside, 'the shown tab is in the strip')
          yield* paths.shoot(page, 'polish-r13/phone-strip-first-phone.png')
          assert.deepStrictEqual(pageErrors, [], 'the page reported no error')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then opens seven panels on a phone.
      240_000,
    )

    it.effect(
      'the first-run card: the composer comes first in Tab order, and the card folds to one line once a thread exists',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]))
          yield* artifacts(paths)
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            yield* seeVisible(page, '#onboarding #onboarding-title', 30_000)
            const walk = yield* cardStopsBeforeComposer(page)
            assert.isTrue(walk.reached, `${viewport.name}: Tab reaches the composer`)
            assert.deepStrictEqual(walk.stops, [], `${viewport.name}: no first-run control comes before the composer`)
            if (viewport.name === 'desktop') {
              yield* paths.shoot(page, `polish-r13/first-run-card-${viewport.name}.png`)
              const { request } = yield* pairedTools(page, viewport)
              yield* request('threads.create', { title: 'First thread' })
            }
            yield* Effect.promise(() => page.reload())
            yield* seeVisible(page, '#onboarding[data-onboarding-collapsed]', 30_000)
            const height = yield* Effect.promise(() => page.locator('#onboarding').evaluate(card => card.getBoundingClientRect().height))
            assert.isAtMost(height, viewport.touch === true ? 76 : 64, `${viewport.name}: the card is one line once a thread exists (${height} px)`)
            yield* paths.shoot(page, `polish-r13/first-run-collapsed-${viewport.name}.png`)
            yield* Effect.promise(() => page.locator('#onboarding [data-onboarding-expand]').click())
            yield* seeVisible(page, '#onboarding #onboarding-essentials')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'the page reported no error')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then walks two viewports.
      240_000,
    )
  })
})
