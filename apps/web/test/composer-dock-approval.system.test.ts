import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fill, notreCli, openSession, pageCaller, platform, press, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * The stack above the composer scrolls inside a fifth of the window (owner round 17), but a question the run waits on may
 * take up to two fifths, so it stays readable without scrolling (lead decision 2026-12-04). It sits
 * right over the message box: the thread's own agent asks it here (`questions.ask`), which parks its run.
 * Screenshots under `apps/web/artifacts/composer-dock/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const prompt = 'Ask me before you ship'
const script = JSON.stringify([
  {
    match: prompt,
    toolCalls: [
      {
        name: 'questions_ask',
        params: { questions: [{ question: 'Ship the release?', options: [{ label: 'Yes' }, { label: 'No' }], allowCustom: true }] },
      },
    ],
  },
  { match: prompt, text: ['Noted the answer.'] },
])

const Created = Schema.Struct({ id: Schema.String })

describe('web: the composer makes room for a request waiting on a person', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'an open question takes up to 40 % of the window, not the stack’s 20 %',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors, home } = yield* openSession(script)
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1') {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            yield* fs.makeDirectory(path.join(paths.artifacts, 'composer-dock'), { recursive: true })
          }
          yield* notreCli(home, ['config', 'set', 'agent-loop.agents', JSON.stringify([{ id: 'default', tools: ['questions.ask'] }])])
          const setup = yield* open(viewports[0]!)
          const call = yield* pageCaller(setup)
          const created = yield* call('threads.create', { title: 'Dock question scratch thread' })
          const thread = Schema.decodeUnknownSync(Created)(created.body).id
          yield* Effect.promise(() => setup.close())

          let asked = false
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(thread)}`))
            const panel = `[data-thread-panel="${thread}"]`
            if (!asked) {
              yield* fill(page, `${panel} #message-draft`, prompt)
              yield* press(page, `${panel} #message-draft`, 'Enter')
              asked = true
            }
            const row = `${panel} [data-part="composer-dock"] [data-question="open"][data-dock-approval]`
            yield* seeVisible(page, row, 30_000)
            const cap = yield* Effect.promise(() =>
              page.evaluate(selector => {
                const dock = document.querySelector(selector)?.closest<HTMLElement>('[data-part="composer-dock"]')
                return dock === null || dock === undefined ? Number.NaN : Number.parseFloat(globalThis.getComputedStyle(dock).maxHeight)
              }, row),
            )
            assert.isAbove(cap, viewport.height * 0.2 + 1, `a row waiting on a person lifts the 20 % cap (${cap} of ${viewport.height})`)
            assert.isAtMost(cap, viewport.height * 0.4 + 1, `the stack still takes at most 40 % (${cap} of ${viewport.height})`)
            yield* paths.shoot(page, `composer-dock/${viewport.name}-01-open-question.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, two viewports.
      120_000,
    )
  })
})
