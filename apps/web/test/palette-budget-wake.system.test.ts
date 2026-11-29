import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { count, fill, openSession, openSettings, platform, press, pressKey, seeAttached, seeText, settingsTab, type Viewport } from './dev-session.ts'

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/**
 * One turn per viewport that spends 42000 tokens of the budget's 80000 (52 %, past its 50 % pause) and leaves a tool
 * step for the resumed run to continue with, then the answer that step leads to.
 */
const pauseScript = JSON.stringify(
  viewports.flatMap(() => [
    {
      text: ['Holding the deploy.'],
      toolCalls: [{ name: 'demo_notify', params: { title: 'Deploy', body: 'held by the budget' } }],
      usage: { inputTokens: 40_000, outputTokens: 2_000 },
    },
    { text: ['It is up.'], usage: { inputTokens: 40, outputTokens: 5 } },
  ]),
)

const wakeScript = JSON.stringify(viewports.map(() => ({ text: ['Deploy started.'] })))

/** The palette with its input ready; every row is a page action or an exposed operation. */
const openPalette = (page: Parameters<typeof fill>[0]) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
  })

/**
 * The budget a person pauses their own run with, as the palette's generated form takes it: 80 000 tokens a day per
 * thread, paused at half of it, which leaves the resumed turn room to finish under the same limit.
 */
const setPausingBudget = (page: Parameters<typeof fill>[0]) =>
  Effect.gen(function* () {
    yield* openPalette(page)
    yield* fill(page, '#palette-input', 'budgets.set')
    yield* Effect.promise(() => page.locator('#palette-list [data-value="tool:budgets.set"]').click())
    yield* seeAttached(page, '#tool-form[data-operation="budgets.set"]')
    yield* fill(page, '#tool-field-budget-id', 'spend-cap')
    yield* Effect.promise(() => page.selectOption('#tool-field-budget-scope', 'thread'))
    yield* Effect.promise(() => page.selectOption('#tool-field-budget-metric', 'tokens'))
    yield* Effect.promise(() => page.selectOption('#tool-field-budget-window', 'day'))
    yield* fill(page, '#tool-field-budget-limit', '80000')
    yield* fill(page, '#tool-field-budget-pause-percent', '50')
    yield* Effect.promise(() => page.locator('#tool-run').click())
    yield* seeAttached(page, '#tool-result')
    yield* press(page, '#tool-run', 'Escape')
  })

describe('web: the palette resumes a paused budget and wakes the thread', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      '⌘K resumes the runs a budget paused, and the resumed turn finishes once',
      () =>
        Effect.gen(function* () {
          // `MAOCODE_WEB_ENABLE=budgets`: the plugin is on, and the budget a person set is what pauses their run.
          const { paths, open, pageErrors } = yield* openSession(pauseScript, { env: { MAOCODE_WEB_ENABLE: 'budgets' } })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `palette-budget-${viewport.name}-${name}.png`)
            yield* setPausingBudget(page)

            yield* fill(page, '#message-draft', `Ship the deploy (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            // 42000 of 80000 tokens: past the pause, before the tool step, and the answer is not there yet.
            yield* seeText(page, '#messages', 'Holding the deploy.')
            yield* seeAttached(page, '#run-state[data-state="paused"]')
            assert.strictEqual(yield* count(page, '#messages', 'It is up.'), 0, 'the paused run wrote no answer')
            yield* seeText(page, '#budget-indicator', '52%')
            yield* shoot('01-paused')

            // The paused run is the row the palette offers: one resume, and the turn continues from its tool step.
            yield* openPalette(page)
            yield* fill(page, '#palette-input', 'resume')
            yield* seeAttached(page, '#palette-list [data-value="action:budget.resume:spend-cap"]')
            assert.strictEqual(yield* count(page, '#palette-list [data-value^="action:budget.resume"]', ''), 1, 'one row per held budget')
            yield* shoot('02-row')
            yield* press(page, '#palette-input', 'Enter')

            yield* seeText(page, '#messages', 'It is up.')
            assert.strictEqual(yield* count(page, '#messages [data-turn="agent"]', 'It is up.'), 1, 'the resumed turn answered once')
            yield* Effect.promise(() => page.locator('#run-state[data-state="paused"]').waitFor({ state: 'detached', timeout: 0 }))
            yield* shoot('03-resumed')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // One dev process (Vite + runtime + SQLite), one Chromium, and two viewports: a budget, a paused run and a resume.
      90_000,
    )

    it.effect(
      '⌘K opens the wake menu, and the person’s choice is the one trigger Settings › Triggers lists',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(wakeScript)
          for (const [index, viewport] of viewports.entries()) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `palette-wake-${viewport.name}-${name}.png`)
            yield* fill(page, '#message-draft', `Ship it (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Deploy started.')

            // The palette opens the menu; the source and the delay are the person's own choice inside it.
            yield* openPalette(page)
            yield* fill(page, '#palette-input', 'wake me')
            yield* seeAttached(page, '#palette-list [data-value="action:wake.open"]')
            yield* press(page, '#palette-input', 'Enter')
            yield* seeAttached(page, '#wake-menu')
            yield* shoot('01-menu')
            yield* Effect.promise(() => page.locator('#wake-30m').click())
            yield* seeText(page, '#wake-list', 'after 30 minutes')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#wake-button').getAttribute('data-count')), '1', 'one wake on the thread')
            yield* Effect.promise(() => page.locator('#wake-30m').focus())
            yield* Effect.promise(() => page.keyboard.press('Escape'))
            yield* Effect.promise(() => page.locator('#wake-menu').waitFor({ state: 'detached', timeout: 0 }))

            // Settings lists the installation's triggers, not one thread's: the palette's wake is there, and each
            // viewport's own choice added one row — the submit ran once.
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Triggers')
            yield* seeAttached(page, '#triggers-list')
            assert.strictEqual(yield* count(page, '#triggers-list [data-trigger]', ''), index + 1, 'one trigger per wake, no duplicate')
            const newest = yield* Effect.promise(() => page.locator('#triggers-list [data-trigger]').first().innerText())
            assert.include(newest, 'after 30 minutes', 'the trigger the palette created is the newest row')
            yield* shoot('02-settings')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // One dev process and one Chromium; a turn, the palette's wake row, the menu's choice and the Settings listing.
      90_000,
    )
  })
})
