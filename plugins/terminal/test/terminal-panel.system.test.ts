import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, Path, Schedule, Schema } from 'effect'
import { fill, openMenu, openSession, paletteRow, platform, pressKey, seeVisible, type Viewport, waitStep } from '@notrecode/web-plugin/testing'

/**
 * The terminal panel on the real dev app, at 1280 and 390 px: Open a terminal (palette) opens a login shell for the
 * focused thread in the layout's bottom dock; typed keys reach the shell and its output is drawn; a reload finds the same
 * shell with its screen; selecting output offers Add … to chat, which leaves an annotation draft on the thread. Closing the
 * panel ends its shell (VS Code's Kill Terminal, iTerm's closed tab; a reload is tmux's detach), so opening another
 * leaves exactly one shell running instead of a pile of forgotten ones (owner r33 item 14).
 *
 * Screenshots under `plugins/terminal/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const Created = Schema.Struct({ id: Schema.String })
const Terminals = Schema.Array(Schema.Struct({ name: Schema.String, status: Schema.String }))
const Drafts = Schema.Struct({ annotations: Schema.Array(Schema.Struct({ text: Schema.String })) })

const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))

    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

/** The shell's screen holds `needle`: xterm draws rows as DOM, so the visible text is the signal. */
const screenShows = (page: Page, needle: string) =>
  waitStep({ page, step: `the terminal shows ${needle}`, locator: page.locator('[data-terminal-screen] .xterm-rows', { hasText: needle }), state: 'attached' })

describe('Terminal panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens a shell for the thread in the bottom dock, runs typed commands, survives a reload and quotes a selection into the message',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['ok'] }]), {
            devArgs: ['--token', 'web-test-owner'],
            // The terminal is the owner's: the page holds the owner's credential, as `notre serve` at this machine gives it.
            env: { NOTRECODE_WEB_OWNER: '1' },
            artifacts: (yield* Path.Path).resolve(import.meta.dirname, '..', 'artifacts'),
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const call = yield* door(page)
            const thread = Schema.decodeUnknownSync(Schema.fromJsonString(Created))(yield* call('threads.create', { title: `Terminal (${viewport.name})` }))
            const base = new URL(page.url()).origin
            yield* Effect.promise(() => page.goto(`${base}/?view=thread&thread=${thread.id}`))
            yield* waitStep({ page, step: 'the page connects', locator: page.locator('#connection[data-status="connected"]'), state: 'attached' })

            yield* paletteRow({ page, query: 'Open a terminal', value: 'action:panel.open:terminal' })
            const screen = viewport.touch === true ? '[data-terminal-screen]' : '[data-wb-bottom] [data-terminal-screen]'
            yield* seeVisible(page, screen, 60_000)
            yield* seeVisible(page, `${screen} .xterm-screen`, 60_000)
            yield* Effect.promise(() => page.locator(`${screen} .xterm-screen`).click())
            yield* Effect.promise(() => page.keyboard.type('echo "hello $((6*7)) from NOTREcode"'))
            yield* pressKey(page, 'Enter')
            yield* screenShows(page, 'hello 42 from NOTREcode')
            yield* paths.shoot(page, `${viewport.name}-terminal-01-shell.png`)

            // A reload reopens this panel's own shell, and its screen comes back. The layout saves the opened panel after
            // a debounce: reloading before that save lands restores a layout without the terminal.
            yield* waitStep({
              page,
              step: 'the layout with the terminal is saved',
              locator: page.locator('[data-wb-root][data-wb-saved="true"]'),
              state: 'attached',
            })
            yield* Effect.promise(() => page.reload())
            yield* waitStep({ page, step: 'the page reconnects', locator: page.locator('#connection[data-status="connected"]'), state: 'attached' })
            yield* seeVisible(page, `${screen} .xterm-screen`, 60_000)
            yield* screenShows(page, 'hello 42 from NOTREcode')
            // The shell is drawn in its own panel: the thread's stack of running processes does not list it as a job.
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('[data-process-row^="terminal:"]').count()),
              0,
              'the terminal is no "Working" process row above the composer',
            )

            // Select the output line with the pointer: the overlay offers to quote it into the thread's message.
            const row = page.locator(`${screen} .xterm-rows > div`, { hasText: 'hello 42 from NOTREcode' }).last()
            const box = yield* Effect.promise(() => row.boundingBox())
            assert.isNotNull(box, 'the output row is drawn before it is selected')
            yield* Effect.promise(async () => {
              await page.mouse.move(box.x + 2, box.y + box.height / 2)
              await page.mouse.down()
              await page.mouse.move(box.x + Math.min(box.width - 2, 260), box.y + box.height / 2, { steps: 8 })
              await page.mouse.up()
            })
            yield* seeVisible(page, '[data-terminal-send]', 30_000)
            yield* paths.shoot(page, `${viewport.name}-terminal-02-selection.png`)
            yield* Effect.promise(() => page.locator('[data-terminal-send]').click())
            yield* seeVisible(page, '[data-terminal-notice]', 30_000)
            const drafts = Schema.decodeUnknownSync(Schema.fromJsonString(Drafts))(yield* call('annotations.list', { threadId: thread.id }))
            assert.isTrue(
              drafts.annotations.some(draft => draft.text.includes('hello 42')),
              `the selection is a draft of the thread (${JSON.stringify(drafts)})`,
            )
            yield* paths.shoot(page, `${viewport.name}-terminal-03-sent.png`)

            const running = Effect.map(call('terminal.list', { thread: thread.id }), text =>
              Schema.decodeUnknownSync(Schema.fromJsonString(Terminals))(text).filter(each => each.status === 'running'),
            )
            /** Reads the thread's running shells until `count` run: each read is the supervisor's own table. */
            const runningReach = (count: number) =>
              running.pipe(Effect.repeat({ until: shells => shells.length === count, schedule: Schedule.spaced('250 millis'), times: 120 }))
            const before = yield* runningReach(1)
            // The visible one: the layout also keeps a Close Terminal for the panel in a strip that is not drawn now. A phone
            // lists its open panels, each with its close, on the More sheet.
            yield* openMenu(page, viewport)
            yield* Effect.promise(() => page.locator('button[aria-label="Close Terminal"]:visible').first().click())
            assert.deepStrictEqual(yield* runningReach(0), [], `closing the panel ends ${before[0]?.name ?? 'its shell'}`)
            if (viewport.touch === true) yield* Effect.promise(() => page.locator('#sidebar [aria-label="Close"]').first().click())

            yield* paletteRow({ page, query: 'Open a terminal', value: 'action:panel.open:terminal' })
            yield* seeVisible(page, `${screen} .xterm-screen`, 60_000)
            const reopened = yield* runningReach(1)
            assert.lengthOf(reopened, 1, 'a terminal opened again runs one shell')
            assert.notStrictEqual(reopened[0]?.name, before[0]?.name, 'the new panel has a shell of its own')
            yield* paths.shoot(page, `${viewport.name}-terminal-04-reopened.png`)
            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then two viewports: the first terminal open waits for Vite to transform xterm.
      240_000,
    )

    // Owner, 2026-12-24: Run in terminal goes to the open terminal, and to a new one while that one runs something.
    it.effect(
      'Run in terminal runs a block in the open terminal, and in a new one while that one is busy',
      () =>
        Effect.gen(function* () {
          const answer = { text: ['Say hello:\n\n```bash\necho "ran $((40 + 2)) from the answer"\n```'] }
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([answer, answer]), {
            devArgs: ['--default-model', 'scripted/default', '--token', 'web-test-owner'],
            // The same shell and prompt on every machine: a person's own prompt puts their account and machine name in the
            // screenshots. Bash runs PROMPT_COMMAND before each prompt, so after the machine's own profile set another one.
            env: { NOTRECODE_WEB_OWNER: '1', SHELL: '/bin/bash', PROMPT_COMMAND: "PS1='$ '", BASH_SILENCE_DEPRECATION_WARNING: '1' },
            artifacts: (yield* Path.Path).resolve(import.meta.dirname, '..', 'artifacts'),
          })
          /** A new thread whose answer holds the block, and its Run in terminal. */
          const answered = Effect.fn('answer with a shell block')(function* (viewport: Viewport) {
            const page = yield* open(viewport)
            yield* fill(page, '#message-draft', 'Show the shell command')
            yield* pressKey(page, 'Enter')
            const run = page.locator('#messages [data-turn="agent"] [data-code-action="terminal/run"]').last()
            const shown = page.locator('[data-terminal]:visible')
            const shows = (text: RegExp) =>
              Effect.promise(() => shown.locator('.xterm-rows', { hasText: text }).waitFor({ state: 'attached', timeout: 60_000 }))

            return { page, shown, shows, pressRun: Effect.promise(() => run.click()) }
          })
          const { page, shown, shows, pressRun } = yield* answered({ name: 'desktop', width: 1280, height: 800 })
          const shownName = Effect.promise(() => shown.getAttribute('data-terminal'))

          yield* pressRun
          yield* shows(/ran 42 from the answer/u)
          const first = yield* shownName
          // Marks this very screen: a panel mounted again would draw a new one, its selection and scroll lost.
          yield* Effect.promise(() => shown.locator('.xterm').evaluate(screen => screen.setAttribute('data-same-screen', '')))

          yield* pressRun
          yield* shows(/ran 42 from the answer.*ran 42 from the answer/su)
          assert.strictEqual(yield* shownName, first, 'the open terminal took the block')
          assert.strictEqual(yield* Effect.promise(() => shown.locator('.xterm[data-same-screen]').count()), 1, 'its screen stayed as it was')
          // The line under the first answer names this machine, and the screenshot is committed.
          yield* Effect.promise(() => page.addStyleTag({ content: '[data-part="answer-receipt"]{visibility:hidden}' }))
          yield* paths.shoot(page, 'desktop-run-in-terminal-01-open-terminal.png')

          // The reused terminal has the keyboard: what the person types reaches it without a click.
          yield* Effect.promise(() => page.keyboard.type('echo "up $((1 + 1))"; cat\n'))
          // Only then does Enter end a line for `cat`: while bash edits its command line, it is a bare carriage return.
          yield* shows(/up 2/u)
          yield* Effect.promise(() => page.keyboard.type('busy\n'))
          yield* shows(/busy.*busy/su)
          yield* pressRun
          yield* Effect.promise(() => page.locator(`[data-terminal]:not([data-terminal="${first ?? ''}"]):visible`).waitFor({ timeout: 60_000 }))
          yield* shows(/ran 42 from the answer/u)

          const phone = yield* answered({ name: 'phone', width: 390, height: 844, touch: true })
          yield* phone.pressRun
          yield* phone.shows(/ran 42 from the answer/u)
          yield* paths.shoot(phone.page, 'phone-run-in-terminal-01-open-terminal.png')

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium: the first terminal open waits for Vite to transform xterm.
      120_000,
    )
  })
})
