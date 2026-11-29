import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { click, fill, openSession, platform, press, seeAttached, seeText, seeVisible, text, type Viewport } from './dev-session.ts'

/**
 * The ask-the-user card the agent loop serves from its own `ui/` folder, drawn in a real browser at both sizes and
 * answered as a person answers it: the choices toggle, the typed answer goes with them, and the HTML preview is a
 * sandboxed frame that takes focus. The question is the scripted model's real `questions.ask` tool call, so the card is
 * the one the product draws.
 *
 * The dev app's one agent is offered the demo tool and the goal tools; the ask tool is not among them, so the scripted
 * turn gains it through `agent-loop.agents` — the product's own setting, which the running app re-reads as its next
 * generation. No dev-only switch is involved.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const cliMain = `${import.meta.dirname}/../../cli/src/main.ts`

/** One `mao` command on the session's home: the same installation the browser drives. */
const mao = (options: { readonly home: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cliMain, ...options.args], {
            cwd: options.home,
            env: { HOME: options.home, MAOCODE_HOME: options.home },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        const [code, stdout, stderr] = yield* Effect.all(
          [handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.stderr.pipe(Stream.decodeText, Stream.mkString)],
          { concurrency: 'unbounded' },
        )
        return { code: Number(code), stdout, stderr }
      }),
    )
  })

/** A command that must work: anything else is the environment, not the behavior under test. */
const works = (options: { readonly home: string; readonly args: ReadonlyArray<string> }) =>
  Effect.flatMap(mao(options), result =>
    result.code === 0
      ? Effect.succeed(result.stdout)
      : Effect.die(new Error(`mao ${options.args.join(' ')} exited ${result.code}: ${result.stdout}${result.stderr}`)),
  )

/** The agent the session runs, with exactly the tools a scripted turn calls: the setting the config built-in serves. */
const grant = (home: string, tools: ReadonlyArray<string>) =>
  works({ home, args: ['config', 'set', 'agent-loop.agents', JSON.stringify([{ id: 'default', tools }])] })

/** One attribute of the first element a selector matches. */
const attribute = (page: Page, selector: string, name: string) => Effect.promise(() => page.locator(selector).first().getAttribute(name))

/** One choice of the card, by its label: the button carries the label and its description as its text. */
const choice = (page: Page, label: string) => Effect.promise(() => page.locator('[data-question] button', { hasText: label }).click())

/**
 * Waits until the card has drawn a choice pressed or not: the click's message reaches the view asynchronously and the
 * re-render replaces the button, so the wait polls the live document rather than the element the click touched.
 */
const drawn = (page: Page, label: string, pressed: boolean) =>
  Effect.promise(() =>
    page.waitForFunction(
      (want: { readonly label: string; readonly pressed: boolean }) => {
        const button = [...document.querySelectorAll('[data-question] button')].find(each => (each.textContent ?? '').includes(want.label))
        return button === undefined ? false : button.hasAttribute('aria-pressed') === want.pressed
      },
      { label, pressed },
      { timeout: 15_000 },
    ),
  )

/**
 * How a choice is drawn, pressed or not: the card paints the pressed state on the button itself (`aria-pressed` and an
 * accent border over the subtle background), and draws a plain border otherwise.
 */
const look = (page: Page, label: string) =>
  Effect.promise(() =>
    page.locator('[data-question] button', { hasText: label }).evaluate(element => ({
      pressed: element.hasAttribute('aria-pressed'),
      accent: (element.getAttribute('style') ?? '').includes('--mao-color-accent'),
    })),
  )

/** Every box height a selector matches, in CSS pixels: the 44 px touch target is measured, not assumed. */
const heights = (page: Page, selector: string) =>
  Effect.promise(() => page.locator(selector).evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height)))

const asked = 'Which environment should the release go to?'
const preview = [
  '<table style="font: 14px system-ui; border-collapse: collapse">',
  '<tr><th style="text-align:left;padding:4px 8px">Environment</th><th style="text-align:left;padding:4px 8px">Cluster</th></tr>',
  '<tr><td style="padding:4px 8px">Staging</td><td style="padding:4px 8px">eu-west</td></tr>',
  '</table>',
].join('')
const typed = 'Ship after the audit'

const questionScript = JSON.stringify(
  viewports.flatMap(viewport => [
    {
      match: `Release the ${viewport.name} build`,
      toolCalls: [
        {
          name: 'questions_ask',
          params: {
            question: asked,
            options: [
              { label: 'Staging', description: 'Ship to the staging cluster first' },
              { label: 'Production', description: 'Ship straight to production' },
            ],
            multiSelect: true,
            allowCustom: true,
            preview,
          },
        },
      ],
    },
    { match: `Release the ${viewport.name} build`, text: ['Noted the answer.'] },
  ]),
)

describe('web: the ask-the-user card in the timeline', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'toggles the choices, sends the typed answer, and shows the sandboxed preview at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, home } = yield* openSession(questionScript)
          yield* grant(home, ['questions.ask'])
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-question-${name}.png`)

            yield* fill(page, '#message-draft', `Release the ${viewport.name} build`)
            yield* press(page, '#message-draft', 'Enter')
            // Bounded: a card that never appears must name its selector, not spend the test's budget.
            yield* seeVisible(page, '[data-question="pending"]', 30_000)
            yield* seeText(page, '[data-question]', asked)

            // The preview is a sandboxed frame: scripts only, no same origin, no network, and the CSP rides in the document.
            const frame = page.locator('[data-question] iframe')
            yield* seeVisible(page, '[data-question] iframe', 15_000)
            assert.strictEqual(yield* attribute(page, '[data-question] iframe', 'sandbox'), 'allow-scripts', 'the preview runs scripts in an opaque origin')
            const documentHtml = yield* Effect.promise(() => frame.evaluate(element => element.getAttribute('srcdoc') ?? ''))
            assert.include(documentHtml, "default-src 'none'", 'the preview document carries its own CSP')
            assert.include(documentHtml, 'eu-west', 'the preview is the HTML the call asked for')
            // Focus reaches the frame: a person can click into the preview and read it with the keyboard. The frame loads
            // its own document, which can take the focus back once, so the wait is on the state, not on the call.
            yield* Effect.promise(() => frame.focus())
            yield* Effect.promise(() =>
              page
                .waitForFunction(() => document.activeElement?.tagName === 'IFRAME', undefined, { timeout: 10_000 })
                .catch(() => {
                  throw new Error('the preview never took focus')
                }),
            )

            // A multi-select card is a group, so several choices are allowed at once.
            yield* seeVisible(page, '[data-question] [role="group"]', 15_000)
            // It toggles: one on, a second on too, then the second off again, each drawn pressed or not.
            const rest = { pressed: false, accent: false }
            assert.deepStrictEqual(yield* look(page, 'Staging'), rest, 'neither choice is pressed yet')
            assert.deepStrictEqual(yield* look(page, 'Production'), rest, 'neither choice is pressed yet')
            yield* choice(page, 'Staging')
            yield* drawn(page, 'Staging', true)
            assert.deepStrictEqual(yield* look(page, 'Staging'), { pressed: true, accent: true }, 'a chosen option is drawn pressed')
            assert.deepStrictEqual(yield* look(page, 'Production'), rest, 'the other choice is untouched')
            yield* choice(page, 'Production')
            yield* drawn(page, 'Production', true)
            assert.deepStrictEqual(yield* look(page, 'Production'), { pressed: true, accent: true }, 'a multi-select card takes a second choice')
            assert.deepStrictEqual(yield* look(page, 'Staging'), { pressed: true, accent: true }, 'the first choice stays pressed')
            yield* choice(page, 'Production')
            yield* drawn(page, 'Production', false)
            assert.deepStrictEqual(yield* look(page, 'Production'), rest, 'a pressed choice toggles off')
            assert.deepStrictEqual(yield* look(page, 'Staging'), { pressed: true, accent: true }, 'the first choice stays pressed')
            // Touch targets: every choice and both actions are at least 44 px tall.
            const boxes = yield* heights(page, '[data-question] button')
            assert.strictEqual(boxes.length, 4, 'two choices and the two actions')
            for (const height of boxes) assert.isAtLeast(height, 43.5, `every control is 44 px tall, measured ${height}`)
            yield* fill(page, '[data-question] textarea', typed)
            yield* shoot('01-pending')

            // Answer as a person: the card sends the choices and the typed answer together.
            yield* click(page, 'button', 'Answer')
            yield* seeAttached(page, '[data-question="answered"]')
            assert.include(
              yield* text(page, '[data-question]'),
              `Answered: Staging, “${typed}”`,
              'the card answered with the chosen option and the typed answer together',
            )
            yield* seeText(page, '#messages', 'Noted the answer.')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* shoot('02-answered')
            // An answered card draws no choices: the decision was taken once.
            assert.strictEqual(yield* Effect.promise(() => page.getByRole('button', { name: 'Answer', exact: true }).count()), 0, 'no second answer')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process (Vite and the runtime), Chromium, one CLI boot on the same home, and two viewports of
      // turns and answers.
      120_000,
    )
  })
})
