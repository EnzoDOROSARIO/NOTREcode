import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { fill, openSession, platform, press, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { Effect, FileSystem, Path, Schema } from 'effect'
const desktop: Viewport = { name: 'desktop', width: 1440, height: 800 }
const Created = Schema.Struct({ id: Schema.String })
const faults = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const row = document.querySelector<HTMLElement>('[data-part="composer-bar"]')
      const card = row?.closest<HTMLElement>('[data-part="composer-card"]')
      if (row === null || card === null || card === undefined) return ['no message box']
      const edge = card.getBoundingClientRect()
      const controls = [...row.querySelectorAll<HTMLElement>('button')]
        .filter(el => el.checkVisibility({ visibilityProperty: true }) && el.closest('[popover], [role="menu"]') === null)
        .map(el => ({ el, name: el.getAttribute('aria-label') ?? el.textContent.trim(), box: el.getBoundingClientRect() }))
      const outside = controls.flatMap(({ el, name, box }) => {
        const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)
        return [
          ...(box.left < edge.left - 0.5 || box.right > Math.min(edge.right, innerWidth) + 0.5 ? [`${name} leaves the box`] : []),
          ...(hit === null || (hit !== el && !el.contains(hit)) ? [`${name} is not hit at its centre`] : []),
        ]
      })
      const line = controls.toSorted((a, b) => a.box.left - b.box.left)
      const under = line.flatMap(({ name, box }, i) => {
        const next = line[i + 1]
        return next !== undefined && next.box.left < box.right - 0.5 ? [`${name} lies under ${next.name}`] : []
      })
      return [...outside, ...under]
    }),
  )
const setWidths = (page: Page, panelWidth: number | null, contextWidth?: number | null) =>
  Effect.promise(() =>
    page.evaluate(
      async ({ panelWidth, contextWidth }) => {
        const panel = document.querySelector<HTMLElement>('[data-thread-panel]')
        if (panel !== null) panel.style.width = panelWidth === null ? '' : `${String(panelWidth)}px`
        const slot = document.querySelector<HTMLElement>('[data-context-slot]')
        if (slot !== null && contextWidth !== undefined) slot.style.width = contextWidth === null ? '' : `${String(contextWidth)}px`
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      },
      { panelWidth, contextWidth },
    ),
  )
const setContext = (page: Page, open: boolean) =>
  Effect.promise(async () => {
    if (open !== (await page.locator('[data-context-slot="folded"]').count()) > 0) return
    await page.locator(open ? '[data-context-slot="folded"] [data-part="context-open"]' : '[data-part="context-fold"]').click()
    await page.locator(open ? '[data-context-slot="column"]' : '[data-context-slot="folded"]').waitFor({ state: 'attached', timeout: 10_000 })
  })
describe('web: the message box row fits a desktop thread pane at any width', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps every control inside the box and keeps the folded controls in ⋯',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-composer-fit-' })
          const gate = path.join(gates, 'open')
          yield* Effect.addFinalizer(() => Effect.ignore(fs.writeFileString(gate, '')))
          const script = JSON.stringify([
            {
              match: 'Water the orchard',
              toolCalls: [{ name: 'shell_run', params: { command: `sh -c 'while [ ! -e ${gate} ]; do sleep 0.05; done; echo released'` } }],
            },
            { match: 'Water the orchard', text: ['Done.'] },
          ])
          const { open, invoke, pageErrors } = yield* openSession(script, {
            devArgs: ['--project', project],
            artifacts: path.join(project, 'artifacts'),
            env: { NOTRECODE_WEB_OWNER: '1' },
          })
          for (const [key, value] of [
            ['agent-loop.agents', [{ id: 'default', tools: ['shell.run'], model: 'scripted/default' }]],
            ['approvals.mode', 'full-access'],
            ['tools.shellDetachAfterMs', 0],
          ] as const)
            yield* invoke('config.set', { key, value })
          const thread = yield* Effect.flatMap(invoke('threads.create', { title: 'Water the orchard' }), Schema.decodeUnknownEffect(Created))
          const page = yield* open(desktop)
          yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(thread.id)}`))
          yield* seeVisible(page, '#message-draft', 30_000)
          yield* seeVisible(page, '[data-approval-mode-chip]', 30_000)
          yield* fill(page, '#message-draft', 'Water the orchard')
          const failures: Array<string> = []
          const sweep = (state: string) =>
            Effect.gen(function* () {
              for (const openContext of [true, false] as const) {
                yield* setWidths(page, null, null)
                yield* setContext(page, openContext)
                for (const [name, panelWidth, contextWidth, closedWidth] of [
                  ['narrow', 900, 500, 260],
                  ['middle', 960, 400, 420],
                ] as const) {
                  yield* setWidths(page, openContext ? panelWidth : closedWidth, openContext ? contextWidth : null)
                  failures.push(...(yield* faults(page)).map(fault => `${state}, context ${openContext ? 'open' : 'closed'}, ${name}: ${fault}`))
                }
              }
              assert.deepStrictEqual(failures, [])
            })
          yield* sweep('idle')
          yield* setWidths(page, null, null)
          yield* setContext(page, true)
          const normal = yield* Effect.promise(() =>
            page.evaluate(() => {
              const shown = (selector: string) => document.querySelector<HTMLElement>(selector)?.checkVisibility({ visibilityProperty: true }) === true
              const text = (selector: string) => document.querySelector(selector)?.textContent?.trim() ?? ''
              return [
                shown('[data-status-button]'),
                shown('[data-part="tools-label"]') && text('[data-part="tools-label"]') === 'Agent',
                shown('[data-approval-mode-chip] > :last-child') && text('[data-approval-mode-chip] > :last-child') === 'Full access',
              ]
            }),
          )
          assert.deepStrictEqual(normal, [true, true, true])
          yield* press(page, '#message-draft', 'Enter')
          yield* seeVisible(page, '#interrupt', 30_000)
          yield* seeVisible(page, '[data-running-tool]', 30_000)
          yield* sweep('running')
          yield* setWidths(page, null, null)
          yield* setContext(page, true)
          yield* setWidths(page, 900, 500)
          yield* Effect.promise(async () => {
            await page.locator('#composer-more').click()
            await page.locator('[data-composer-more]').waitFor({ state: 'visible', timeout: 10_000 })
            await page.waitForFunction(
              () => [...document.querySelectorAll('[data-composer-more] [data-more-entry]')].some(el => el.getAttribute('data-more-entry') === 'page:status'),
              undefined,
              { timeout: 10_000 },
            )
            await page.keyboard.press('Escape')
            await page.locator('#composer-more').click()
            await page.locator('[data-more-entry="agent-loop.plan"]').click()
            await page.locator('[data-part="composer-bar"] [data-mode="plan"]').waitFor({ state: 'attached', timeout: 10_000 })
          })
          yield* sweep('plan')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // One dev server and Chromium, across four widths and three states.
      120_000,
    )
  })
})
