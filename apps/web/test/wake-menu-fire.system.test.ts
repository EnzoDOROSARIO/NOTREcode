import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { fill, openSession, platform, press, pressKey, seeAttached, seeText, type Viewport } from './dev-session.ts'

/**
 * The rows "Wake me when…" offers, executed in a browser (`plans/17` W8): the menu was proven by unit tests only, and
 * nothing drove a chosen row to a real trigger. This does, on the running app with the scripted model:
 *
 * - "In 30 minutes" creates a `timer` trigger — `triggers.list` (the CLI against the same home) names it, its source and
 *   the thread the panel shows — and its own fire command (`triggers.fire`, driven from the palette's generated form, the
 *   same call `mao triggers fire` makes) puts the wake in that thread and starts the turn that answers it, no clock
 *   involved;
 * - "This run finishes" is offered only while the thread's run is live (it parks on the demo tool's ask guard) and sends a
 *   `run` source for that very run; its fire lands the wake in the same thread.
 *
 * A row bound to the wrong source type or the wrong target fails here: the CLI reads what the menu actually stored, not
 * what it drew.
 *
 * Screenshots under `apps/web/artifacts/wake-menu/` with `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1280, height: 900, colorScheme: 'light' },
  { name: 'desktop-dark', width: 1280, height: 900, colorScheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true },
  { name: 'phone-dark', width: 390, height: 844, colorScheme: 'dark', touch: true },
]

/**
 * The parked-run case parks and fires a turn per viewport: a light desktop and a dark 390 px phone, the two the shot
 * budget allows for the slower flow (the timer case covers all four).
 */
const runViewports: ReadonlyArray<Viewport> = viewports.filter(viewport => viewport.name === 'desktop-light' || viewport.name === 'phone-dark')

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const cliMain = `${import.meta.dirname}/../../cli/src/main.ts`

/** One `mao` command on this session's home, as a person would run it against the app's own installation. */
const mao = (options: { readonly home: string; readonly args: ReadonlyArray<string>; readonly env?: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cliMain, ...options.args], {
            cwd: options.home,
            env: { HOME: options.home, MAOCODE_HOME: options.home, MAOCODE_OPEN: '0', ...options.env },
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

const Trigger = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  enabled: Schema.Boolean,
  source: Schema.Struct({ type: Schema.String, config: Schema.Record(Schema.String, Schema.Json) }),
  action: Schema.Struct({ _tag: Schema.String, threadId: Schema.String }),
})
const Triggers = Schema.fromJsonString(Schema.Array(Trigger))

const Run = Schema.Struct({ runId: Schema.String, state: Schema.String, threadId: Schema.String })
const Runs = Schema.fromJsonString(Schema.Array(Run))

/** `triggers.list` for one thread: what the menu actually stored, read by the CLI on the app's home. */
const listedTriggers = (home: string, thread: string) =>
  Effect.gen(function* () {
    const result = yield* mao({ home, args: ['triggers', 'list', '--thread', thread, '--json'] })
    if (result.code !== 0) return yield* Effect.die(new Error(`mao triggers list exited ${String(result.code)}: ${result.stderr}`))
    return yield* Schema.decodeUnknownEffect(Triggers)(result.stdout)
  })

/** The thread's run the app is holding: the parked turn the run row wakes on. */
const parkedRun = (home: string, thread: string) =>
  Effect.gen(function* () {
    const result = yield* mao({ home, args: ['runs', 'list', '--thread', thread, '--state', 'parked', '--json'] })
    if (result.code !== 0) return yield* Effect.die(new Error(`mao runs list exited ${String(result.code)}: ${result.stderr}`))
    const runs = yield* Schema.decodeUnknownEffect(Runs)(result.stdout)
    return runs[0]?.runId ?? ''
  })

/** The address bar's open thread (`url-state.ts`): the panel the menu was opened on is the one it names. */
const openThread = (page: Page) => Effect.sync(() => new URL(page.url()).searchParams.get('thread') ?? '')

/** The trigger's own fire command, as the palette's generated form takes it: `triggers.fire` with the id and the event. */
const fireFromPalette = (page: Page, options: { readonly id: string; readonly summary: string }) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', 'triggers.fire')
    yield* Effect.promise(() => page.locator('#palette-list [data-value="tool:triggers.fire"]').click())
    yield* seeAttached(page, '#tool-form[data-operation="triggers.fire"]')
    yield* fill(page, '#tool-field-id', options.id)
    yield* fill(page, '#tool-field-summary', options.summary)
    yield* Effect.promise(() => page.locator('#tool-run').click())
    yield* seeAttached(page, '#tool-result')
    const result = yield* Effect.promise(() => page.locator('#tool-result').innerText())
    yield* press(page, '#palette-input', 'Escape')
    yield* Effect.promise(() => page.locator('#tool-form').waitFor({ state: 'detached', timeout: 5_000 }))
    return result
  })

/** Escape from inside the menu, the way a person closes it: at 390 px it covers the header button that toggles it. */
const closeMenu = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator('#wake-30m').focus())
    yield* press(page, '#wake-30m', 'Escape')
    yield* Effect.promise(() => page.locator('#wake-menu').waitFor({ state: 'detached', timeout: 5_000 }))
  })

describe('web: the wake menu’s rows reach the kernel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      '“In 30 minutes” stores a timer trigger, and the trigger’s own fire wakes the thread and its agent answers',
      () =>
        Effect.gen(function* () {
          // Two turns per viewport: the person's message, then the turn the fired wake starts.
          const script = JSON.stringify(viewports.flatMap(() => [{ text: ['Deploy started.'] }, { text: ['Woken: the deploy check is green.'] }]))
          const { paths, open, pageErrors, home } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `wake-menu/${viewport.name}-${name}.png`)

            yield* fill(page, '#message-draft', `Ship the deploy (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Deploy started.')
            const thread = yield* openThread(page)
            assert.notStrictEqual(thread, '', 'the address bar names the open thread')

            yield* Effect.promise(() => page.locator('#wake-button').click())
            yield* seeAttached(page, '#wake-menu')
            yield* Effect.promise(() => page.locator('#wake-30m').click())
            yield* seeAttached(page, '#wake-list li')

            // What the row stored: a timer trigger on this thread, one fire, enabled.
            const listed = yield* listedTriggers(home, thread)
            assert.strictEqual(listed.length, 1, 'the row created one trigger')
            const trigger = listed[0]
            assert.isDefined(trigger)
            assert.strictEqual(trigger.source.type, 'timer', 'the row schedules a timer, not another source')
            assert.strictEqual(trigger.source.config['after'], '30m', 'the timer is the delay the row names')
            assert.strictEqual(trigger.action._tag, 'Wake', 'the trigger wakes a thread')
            assert.strictEqual(trigger.action.threadId, thread, 'the trigger wakes the thread the menu was opened on')
            assert.isTrue(trigger.enabled, 'the wake is armed')
            assert.strictEqual(trigger.summary, 'after 30 minutes', 'the summary is the delay, once')
            yield* seeText(page, '#wake-list li', 'after 30 minutes')
            yield* shoot('01-scheduled')

            // The trigger's own fire, not the wall clock: the wake lands in the thread and the agent answers it.
            const fired = yield* fireFromPalette(page, { id: trigger.id, summary: '30 minutes elapsed' })
            assert.match(fired, /fired/u, `the fire ran (${fired})`)
            yield* seeText(page, '#messages', 'Woken by trigger')
            yield* seeText(page, '#messages', '30 minutes elapsed')
            yield* seeText(page, '#messages', 'Woken: the deploy check is green.')
            yield* closeMenu(page)
            yield* shoot('02-fired')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // One dev process (Vite + runtime + SQLite), one Chromium, four viewports: a turn, a menu choice, a CLI read, a fire.
      150_000,
    )

    it.effect(
      '“This run finishes” is offered only while the run is live, and its fire lands in the thread',
      () =>
        Effect.gen(function* () {
          // One parked turn per viewport: the scripted model calls the demo tool, whose ask guard holds the run.
          const script = JSON.stringify(runViewports.flatMap(() => [{ text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'a note' } }] }]))
          const { paths, open, pageErrors, home } = yield* openSession(script)
          for (const viewport of runViewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `wake-menu/${viewport.name}-${name}.png`)

            // No run yet: the menu offers no run wake.
            yield* fill(page, '#message-draft', `Write a note (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#approval', 'Demo write')
            const thread = yield* openThread(page)
            assert.strictEqual(yield* listedTriggers(home, thread).pipe(Effect.map(listed => listed.length)), 0, 'no wake before the menu')

            yield* Effect.promise(() => page.locator('#wake-button').click())
            yield* seeAttached(page, '#wake-menu')
            const runRow = page.locator('#wake-run')
            assert.strictEqual(yield* Effect.promise(() => runRow.count()), 1, 'a live run is what the run row waits for')
            yield* shoot('03-run-row')
            yield* Effect.promise(() => runRow.click())
            yield* seeAttached(page, '#wake-list li')

            const listed = yield* listedTriggers(home, thread)
            assert.strictEqual(listed.length, 1, 'the run row created one trigger')
            const trigger = listed[0]
            assert.isDefined(trigger)
            assert.strictEqual(trigger.source.type, 'run', 'the row waits on a run, not another source')
            const runId = yield* parkedRun(home, thread)
            assert.notStrictEqual(runId, '', 'the app holds a parked run on this thread')
            const watched = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(trigger.source.config['runIds'])
            assert.deepStrictEqual(watched, [runId], 'the row names the run the panel shows, not another')
            assert.strictEqual(trigger.action.threadId, thread, 'the trigger wakes the thread the menu was opened on')
            yield* seeText(page, '#wake-list li', trigger.summary)

            const fired = yield* fireFromPalette(page, { id: trigger.id, summary: 'the run finished' })
            assert.match(fired, /fired/u, `the fire ran (${fired})`)
            yield* seeText(page, '#messages', 'Woken by trigger')
            yield* seeText(page, '#messages', 'the run finished')
            yield* closeMenu(page)
            yield* shoot('04-run-fired')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // The same session shape, with an approval-parked turn and a second menu choice.
      150_000,
    )
  })
})
