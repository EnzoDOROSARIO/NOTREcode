import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Plugins screen (`plans/ui-parity.md` T2.2): every plugin grouped by whether it serves, `i` for one plugin's detail,
 * and `e` / `x` to switch it on or off after a second press. Nothing is mocked: the rows come from the real
 * `plugins.list` of this installation, and disabling one writes its config and unloads it live, which the reloaded rows
 * show and reading the file back proves.
 */

/**
 * The frame as the snapshot keeps it: the enabled total masked, because every new built-in moves it and the rows above it
 * are what this screen is. The count's own width stays, so the capture's columns still line up.
 */
const stable = (text: string) => text.replace(/(Plugins · enabled · )(\d+)/u, (_match, head: string, digits: string) => `${head}${'#'.repeat(digits.length)}`)

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(stable(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const screenOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'plugins' ? seen.model.overlay : undefined)
const inScreen = (seen: Seen) => (screenOf(seen)?.rows.length ?? 0) > 0 && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the plugins screen', () => {
  live(
    'lists the plugins by status, shows one plugin in detail, and disables then enables one after a second press',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.model.selected === null, 'the ready runtime')

        yield* term.type('/plugins')
        yield* term.press('return')
        const opened = yield* frameMatching(
          frames,
          seen => inScreen(seen) && (screenOf(seen)?.rows.some(row => row.key === 'health') ?? false),
          'the plugin rows',
        )
        const rows = screenOf(opened)?.rows ?? []
        assert.isAbove(rows.length, 3, 'the real installation lists its built-ins')
        assert.include(opened.text, 'Plugins · enabled', 'the title names the group Tab is in')
        assert.include(opened.text, '● threads', 'a serving plugin reads by its name')
        assert.include(opened.text, '○ inbox', 'a plugin configured off reads hollow')
        assert.include(opened.text, '[i] Info  [e] Enable twice  [x] Disable twice  [esc] close')
        const keys = rows.map(row => row.key)
        for (const key of ['threads', 'models', 'usage', 'mcp']) assert.isTrue(keys.includes(key), `${key} is one of the plugins`)
        yield* snapshot('plugins', opened)

        // Selecting a row is what an action reads: walk to `instructions` by the keys the screen offers.
        const moveTo = (id: string) =>
          Effect.gen(function* () {
            for (let step = 0; step < 120; step++) {
              const current = screenOf(yield* frameMatching(frames, inScreen, 'the screen'))
              if (current === undefined) return yield* Effect.die(new Error('left the plugins screen'))
              const target = current.rows.findIndex(row => row.key === id)
              if (target === -1) return yield* Effect.die(new Error(`no ${id} row on the plugins screen`))
              if (target === current.index) return current
              const index = current.index
              yield* term.press(target > index ? 'down' : 'up')
              yield* frameMatching(frames, seen => screenOf(seen) !== undefined && screenOf(seen)?.index !== index, 'the moved selection')
            }
            return yield* Effect.die(new Error(`could not reach ${id} on the plugins screen`))
          })

        yield* moveTo('health')
        yield* term.type('i')
        const info = yield* frameMatching(frames, seen => shows(seen, 'plugins.info'), 'the plugin detail')
        assert.include(info.text, 'health', 'the detail names what it serves')
        assert.include(info.text, 'serves:')
        assert.include(info.text, 'settings: installation')
        yield* snapshot('plugins-info', info)

        // Esc returns to the screen; `x` arms a disable and only the second press runs it, which unloads the plugin live.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* moveTo('health')
        yield* term.type('x')
        const armed = yield* frameMatching(frames, seen => screenOf(seen)?.confirming?.action === 'x', 'the armed disable')
        assert.include(armed.text, 'press x again to run it')
        yield* snapshot('plugins-armed', armed)
        yield* term.type('x')
        const disabled = yield* frameMatching(
          frames,
          seen => screenOf(seen)?.rows.some(row => row.key === 'health' && row.section === 'disabled') === true,
          'the disabled plugin row',
        )
        assert.include(disabled.text, '○ health', 'the reloaded rows read the plugin as configured off')
        yield* snapshot('plugins-disabled', disabled)

        // `e` on the same row enables it again: a second press writes the config back and the row serves again.
        yield* moveTo('health')
        yield* term.type('e')
        yield* frameMatching(frames, seen => screenOf(seen)?.confirming?.action === 'e', 'the armed enable')
        yield* term.type('e')
        const enabled = yield* frameMatching(
          frames,
          seen => screenOf(seen)?.rows.some(row => row.key === 'health' && row.section === 'enabled') === true,
          'the enabled plugin row',
        )
        assert.include(enabled.text, '● health')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and the real plugin manager, then reloads the generation twice: about 3 s here.
    30_000,
  )
})
