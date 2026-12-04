import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { ThreadRegions } from '../src/web/shell/thread/thread-regions.ts'
import { openSession, platform, pressKey, seeText, type Viewport, waitStep } from './dev-session.ts'

/**
 * The thread panel's regions on the real page (`plans/work`, U5): a thread tab's header, body and composer are each a
 * named slot, its built-in content a core item, and the region and item wrappers are `display: contents`, so the page a
 * person sees is the one it was before the wrappers. The four shots are the evidence: a wide page and a phone, light
 * and dark, each with a thread open.
 *
 * The header boxes are the guard for the flattening: the panel's own elements are the row's flex items now, so the model
 * chip still leads the row at its left and the commands control still ends it at its right.
 */

/** The four looks the evidence is shot in: a wide page and a phone, light and dark, each its own page. */
const looks: ReadonlyArray<{ readonly id: string; readonly viewport: Viewport; readonly phone: boolean }> = [
  { id: 'u5-desktop-light', viewport: { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }, phone: false },
  { id: 'u5-desktop-dark', viewport: { name: 'desktop-dark', width: 1280, height: 800, colorScheme: 'dark' }, phone: false },
  { id: 'u5-phone-light', viewport: { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true }, phone: true },
  { id: 'u5-phone-dark', viewport: { name: 'phone-dark', width: 390, height: 844, colorScheme: 'dark', touch: true }, phone: true },
]

/** One answer per look: a page sends its draft and the scripted model answers it, which opens the thread. */
const script = JSON.stringify(looks.map(look => ({ text: [`Answered (${look.id}).`] })))

const regions = {
  'thread.header': ['core:lead', 'core:lead-actions', 'core:title', 'core:budget', 'core:actions', 'core:run-state', 'core:trail'],
  'thread.body': ['core:landing', 'core:onboarding', 'core:timeline', 'core:run-control', 'core:review', 'core:holds'],
  'thread.composer': ['core:notices', 'core:composer'],
  'thread.composer.start': ['core:attach', 'core:plan', 'core:folder'],
  'thread.composer.end': ['core:more', 'core:model', 'core:running', 'core:context', 'core:send'],
  'thread.composer.dock': ['core:live', 'core:reminders', 'core:queue'],
  'thread.composer.meter': ['core:meter'],
  'thread.rail': ['core:rail'],
} as const

/** Every region drawn in the thread panel, its items in order, and the two wrappers the shell added. */
const conform = (page: Page) =>
  Effect.promise(async () => {
    const state = await page.evaluate(() => {
      const panel = document.querySelector('[data-thread-panel]:not([data-thread-panel=""])')
      if (panel === null) return null
      return {
        drawn: [...panel.querySelectorAll('[data-ui-region]')].map(region => region.getAttribute('data-ui-region')),
        items: Object.fromEntries(
          [...panel.querySelectorAll('[data-ui-region]')].map(region => [
            region.getAttribute('data-ui-region'),
            [...region.children].map(item => item.getAttribute('data-ui-item')),
          ]),
        ),
        wrapperless: [...panel.querySelectorAll('[data-ui-region] > *')].every(item => item.hasAttribute('data-ui-item')),
        header: panel.querySelector('header')?.getBoundingClientRect() ?? null,
        panelHeight: panel.getBoundingClientRect().height,
        chip: panel.querySelector('[data-part="composer-card"] [data-ui-item="core:model"] button')?.getBoundingClientRect() ?? null,
        runState: panel.querySelector('[data-ui-item="core:run-state"] > *')?.getBoundingClientRect() ?? null,
        trail: panel.querySelector('[data-ui-item="core:trail"] [id^="thread-menu"]')?.getBoundingClientRect() ?? null,
        composer: panel.querySelector('[data-ui-region="thread.composer"] [data-composer-island]')?.getBoundingClientRect() ?? null,
      }
    })
    assert.isNotNull(state, 'a thread tab is open')
    if (state === null) return state
    assert.deepStrictEqual(state.drawn.toSorted(), Object.values(ThreadRegions).toSorted(), 'the panel draws each of its regions')
    // Plugin items (the agent preset in the start group) register as their plugin's UI arrives: the core items are the panel's.
    for (const [name, ids] of Object.entries(regions))
      assert.deepStrictEqual(
        (state.items[name] ?? []).filter((id: string | null) => id?.startsWith('core:') === true),
        ids,
        `${name} draws its core items in order`,
      )
    assert.isTrue(state.wrapperless, 'every child of a region is an item')
    return state
  })

describe('the thread panel’s regions on the real page', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws a thread tab’s header, body and composer through their regions, on the wide page and the phone',
      () =>
        Effect.gen(function* () {
          // A home of this test's own, with every profile variable pinned under it: the first-run card settles on the
          // same line on any machine, so the shots are the panel's and not the developer's logins.
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-web-thread-regions-' })
          const home = path.join(scratch, 'home')
          yield* fs.makeDirectory(home, { recursive: true })
          const { paths, open, pageErrors } = yield* openSession(script, {
            env: {
              HOME: home,
              CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
              CODEX_HOME: path.join(home, '.codex'),
              OPENCODE_CONFIG_DIR: path.join(home, '.config', 'opencode'),
              XDG_DATA_HOME: path.join(home, '.local', 'share'),
            },
          })
          for (const look of looks) {
            const page = yield* open(look.viewport)
            yield* waitStep({ page, step: 'the thread layout loaded', locator: page.locator('#thread-view [data-wb-root]:not([data-wb-loading])') })
            // A draft sent opens the thread: the panel's thread id stops being empty.
            yield* waitStep({ page, step: 'the composer drew', locator: page.locator('#message-draft') })
            yield* Effect.promise(() => page.locator('#message-draft').click())
            yield* Effect.promise(() => page.keyboard.type(`Hello from ${look.id}`))
            yield* pressKey(page, 'Enter')
            yield* seeText(page, '#messages', `Answered (${look.id}).`)
            yield* waitStep({ page, step: 'the thread tab drew', locator: page.locator('[data-thread-panel]:not([data-thread-panel=""])') })

            const state = yield* conform(page)
            // The wrappers have no box: the panel still fills its height, its header keeps its touch height, and the
            // composer sits at the bottom of the column.
            assert.isAtLeast(Math.round(state.panelHeight), look.phone ? 640 : 700, 'the panel fills its area')
            assert.isNotNull(state.header, 'the header drew')
            assert.isNotNull(state.composer, 'the composer is inside its region')
            assert.isNotNull(state.chip, 'the model chip drew inside the composer card')
            assert.isNotNull(state.runState, 'the run state drew')
            if (state.header === null || state.chip === null || state.runState === null) continue
            assert.isAtLeast(Math.round(state.header.height), look.phone ? 52 : 44, 'the header keeps its height')
            // DSH's layout: the model chip sits in the composer card under the header; the run state sits at the header
            // row's end, right before DSH's trail (the thread's ⋯ and the right panel's toggle, owner round 4).
            assert.isAbove(Math.round(state.chip.top), Math.round(state.header.bottom), 'the chip is below the header, in the composer')
            if (!look.phone && state.trail !== null) {
              assert.isAtMost(Math.round(state.runState.right), Math.round(state.trail.left), 'the run state comes before the trail')
              assert.isBelow(Math.round(state.trail.left - state.runState.right), 24, 'the run state sits at the row’s end, before the trail')
            }
            if (!look.phone) assert.isNotNull(state.trail, 'the header ends with the trail')
            yield* paths.shoot(page, `${look.id}.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // One dev process, one Chromium browser and four pages.
      120_000,
    )
  })
})
