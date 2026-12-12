import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@notrecode/sdk'
import { Effect, Fiber, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Budgets screen (`plans/work/ui-parity.md` T2.1): spent against the limit and what is left for every budget, grouped by
 * how close it is (Tab moves between the groups), with `u` resuming the runs one held. Nothing is mocked: the test
 * declares real budgets in the installation config, records real `usage.record` entries, and the screen reads the
 * statuses the budgets plugin computes from them.
 */

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'budgets' && seen.text.includes('$2.0900') && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * Three budgets over the same spend, one per state: 3 calls of 2 (exhausted), 61.1k of 70k tokens (alert at the
 * default 80 %) and $2.09 of $4 (ok). The config declares them, which is what turns the budgets plugin on.
 */
const config = {
  plugins: {
    builtin: {
      inbox: { enabled: false },
      budgets: {
        config: {
          budgets: [
            { id: 'hourly', scope: 'installation', metric: 'calls', window: 'total', limit: 2 },
            { id: 'turn-budget', scope: 'installation', metric: 'tokens', window: 'total', limit: 70_000 },
            { id: 'daily', scope: 'installation', metric: 'costMicros', window: 'day', limit: 4_000_000 },
          ],
        },
      },
    },
  },
}

interface Call {
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costMicros: number
}

/** One recorded model call: the spend the budgets count. */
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

describe('the budgets screen', () => {
  live(
    'shows spent and left per budget grouped by state, and resumes the runs a budget held',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
        })
        yield* Effect.addFinalizer(() => connection.close)

        // $2.09 over three calls and 61.1k tokens: the same spend each budget reads in its own metric.
        yield* connection.invokeEncoded('usage.record', call({}))
        yield* connection.invokeEncoded('usage.record', call({}))
        yield* connection.invokeEncoded('usage.record', call({ model: 'openai/gpt-5', inputTokens: 9_000, outputTokens: 900, costMicros: 240_000 }))

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.model.selected === null, 'the ready runtime')

        yield* term.type('/budgets')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen, 'the budget rows')
        assert.include(opened.text, 'Budgets · exhausted · 3', 'the title names the group Tab is in and the row count')
        assert.include(opened.text, '› ✗ hourly', 'the fullest budget comes first')
        assert.include(opened.text, '3 / 2 calls · 150% · 0 left')
        assert.include(opened.text, '! turn-budget')
        assert.include(opened.text, '61.1k / 70.0k tokens · 87% · 8.9k left')
        assert.include(opened.text, '● daily')
        assert.include(opened.text, '$2.0900 / $4.0000 · 52% · $1.9100 left')
        assert.include(opened.text, '[u] Resume  [esc] close')
        yield* snapshot('budgets', opened)

        // Tab moves to the alert group, on its first row: the state a budget is in is the section.
        yield* term.press('tab')
        const alert = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.section === 1,
          'the alert group',
        )
        assert.include(alert.text, 'Budgets · alert · 3')
        assert.match(alert.text, /› ! turn-budget/u)

        // `u` resumes the held runs of the selected budget; nothing was held here, so the view says what to do instead.
        yield* term.type('u')
        // The status answering means the row's own id reached the real contract: an unknown id is a BudgetNotFound failure.
        const resumed = yield* frameMatching(frames, seen => shows(seen, 'no runs were held by this budget'), 'the resume result')
        assert.include(resumed.text, 'budgets.resume')
        assert.notInclude(resumed.text, 'failed')
        assert.include(resumed.text, 'budgets override')
        yield* snapshot('budgets-resume', resumed)

        // Esc goes back to the screen (which reloads the statuses), Esc again closes it, then ctrl+q quits.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and the budgets plugin and runs the TUI's real loop: about 2 s here, more when loaded.
    30_000,
  )
})
