import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { Effect, Fiber, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Usage screen (`plans/ui-parity.md` T2.1): what the recorded model calls cost, by model, with `t` for the same
 * report by thread. Nothing is mocked: the test records real `usage.record` entries into the runtime's SQLite store, and
 * the screen reads them back through the real `usage.report`, whose order (by the grouped column) fixes the rows.
 */

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

/** No thread is open here, so the frame is settled once the runtime answered: nothing else fills the status line. */
const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'usage' && seen.text.includes('anthropic/claude-sonnet') && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

interface Call {
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly costMicros: number
  readonly measured: boolean
}

/** One model call's numbers, as `usage.record` takes them; `measured: false` marks an estimate. */
const call = (change: Partial<Call> = {}) =>
  ({
    provider: 'anthropic',
    model: 'anthropic/claude-sonnet',
    inputTokens: 24_000,
    outputTokens: 1_600,
    cachedTokens: 20_000,
    cacheWriteTokens: 0,
    costMicros: 925_000,
    measured: true,
    ...change,
  }) satisfies Schema.Json

describe('the usage screen', () => {
  live(
    'lists what the recorded calls cost by model, and reads the same report by thread',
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

        // Two calls on one model (the first in a thread) and one estimated call on another: the rows add them up.
        yield* connection.invokeEncoded('usage.record', { ...call(), thread: 't-1' })
        yield* connection.invokeEncoded('usage.record', call())
        yield* connection.invokeEncoded(
          'usage.record',
          call({ model: 'openai/gpt-5', inputTokens: 9_000, outputTokens: 900, cachedTokens: 0, costMicros: 240_000, measured: false }),
        )

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.model.selected === null, 'the ready runtime')

        yield* term.type('/usage')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen, 'the usage rows')
        assert.include(opened.text, 'Usage · 2', 'the title names the row count')
        assert.include(opened.text, '› anthropic/claude-sonnet', 'the report starts with its first model')
        assert.include(opened.text, '2 calls · 48.0k in · 3.2k out · $1.8500')
        assert.include(opened.text, 'openai/gpt-5')
        assert.include(opened.text, '1 call · 9.0k in · 900 out · $0.2400 · est.', 'an estimate says so')
        assert.include(opened.text, '[t] By thread  [esc] close')
        yield* snapshot('usage', opened)

        // `t` reads the same entries grouped by thread: the totals, the threadless call, and the threaded one.
        yield* term.type('t')
        const byThread = yield* frameMatching(frames, seen => shows(seen, 'by thread · 2 threads'), 'the by-thread result')
        assert.include(byThread.text, 'by thread · 2 threads · 3 calls · $2.0900')
        assert.include(byThread.text, '(no thread) · 2 calls · 33.0k in · 2.5k out · 61% cached · $1.1650')
        assert.include(byThread.text, 't-1 · 1 call · 24.0k in · 1.6k out · 83% cached · $0.9250')
        yield* snapshot('usage-by-thread', byThread)

        // Esc goes back to the screen (which reloads its rows), Esc again closes it, then ctrl+q quits.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop: about 2 s here, more when the machine is loaded.
    30_000,
  )
})
