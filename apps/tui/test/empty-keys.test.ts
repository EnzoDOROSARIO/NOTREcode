import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import activityScreen from '@notrecode/activity/tui/activity'
import type { Connection } from '@notrecode/sdk/client'
import { Effect, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { step } from '../src/app/loop.ts'
import { type Command, emptyField, type Model, TuiModel } from '../src/app/model.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { makeInputDecoder } from '../src/input/keys.ts'
import { Canvas } from '../src/render/screen.ts'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { charInput, makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * A screen key pressed while the screen lists nothing (quality session P, the TUI on Linux, finding #7): `/goals` on a
 * fresh installation draws `Goals · 0`, `nothing yet` and a footer promising `[p] Pause  [u] Resume  [i] Progress`, and
 * pressing any of them left the frame identical — the dispatch in `update.ts` returned early whenever the list had no row
 * under the cursor, whatever the key needs. A key whose input reads no row runs on an empty list (a create form, a
 * narrower read); one that reads the picked row has nothing to read, and says `nothing to <label> yet` in the status line
 * beside the screen's own `nothing yet`, instead of silence.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

/** The connection the TUI really drives, plus the operations it asked for: a refused key must ask for nothing. */
const recorded = (calls: Ref.Ref<ReadonlyArray<Call>>, connection: Connection) => ({
  ...connection,
  invokeEncoded: (operation: string, input: Schema.Json) =>
    connection.invokeEncoded(operation, input).pipe(Effect.tap(() => Ref.update(calls, all => [...all, { operation, input }]))),
})

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen, id: string) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === id && !seen.model.overlay.loading && seen.model.tools !== null && settled(seen)
const rowsOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows.length : -1)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** Every built-in the TUI boots but the one this session never needs; the goals plugin is on by default in every profile. */
const config = { plugins: { builtin: { inbox: { enabled: false } } } }

type Term = Effect.Success<ReturnType<typeof makeTestTerminal>>
type Frames = Effect.Success<typeof makeFrames>

/** `/goals` typed in the composer, run, and the empty screen it opened once it had its rows and the exposed operations. */
const openGoals = (term: Term, frames: Frames) =>
  Effect.gen(function* () {
    yield* frameMatching(frames, settled, 'the ready runtime')
    yield* term.type('/goals')
    yield* frameMatching(frames, seen => seen.text.includes('/goals') && seen.model.focus === 'composer', 'the slash row')
    yield* term.press('return')
    return yield* frameMatching(frames, seen => inScreen(seen, 'goals') && seen.model.tools !== null, 'the goals screen')
  })

describe('a key pressed on the goals screen when this installation has no goal', () => {
  live(
    'pause, resume and progress each say there is nothing to act on, and ask the kernel for nothing',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const connection = recorded(calls, yield* bootedConnection({ home, project: null, capabilities: ['models', 'agent-loop'] }))
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)

        const opened = yield* openGoals(term, frames)
        assert.strictEqual(rowsOf(opened), 0, 'a fresh installation has no goal to list')
        assert.include(opened.text, 'Goals · 0', 'the screen says it lists none')
        assert.include(opened.text, 'nothing yet', 'and its list says so in its own words')

        // Each key the footer offers on that empty list: the frame answers, and no `goals.*` call is made with no id.
        for (const [key, said] of [
          ['p', 'nothing to pause yet'],
          ['u', 'nothing to resume yet'],
          ['i', 'nothing to progress yet'],
        ] as const) {
          yield* term.type(key)
          const answered = yield* frameMatching(frames, seen => seen.model.notice === said, `the ${key} answer`)
          assert.strictEqual(rowsOf(answered), 0, `the ${key} press leaves the empty list as it was`)
          assert.include(answered.text, 'nothing yet', `the ${key} press keeps the screen's own empty line`)
        }

        const asked = (yield* Ref.get(calls)).filter(call => ['goals.pause', 'goals.resume', 'goals.get'].includes(call.operation))
        assert.deepStrictEqual(asked, [], 'no key runs a goal operation without a goal to run it on')
      }),
    20_000,
  )
})

/** The overlay a screen draws before any read answered: no row under the cursor, which is what an empty list gives. */
const emptyScreen = (id: string): Model['overlay'] => ({
  _tag: 'Screen',
  id,
  index: 0,
  rowKey: null,
  section: 0,
  rows: [],
  confirming: null,
  error: '',
  loading: false,
  query: emptyField,
  filtering: false,
})

describe('a screen key whose input reads no row', () => {
  it('runs on an empty list, where one that reads the picked row cannot', () => {
    ScreenRegistry.remember(activityScreen)
    let model: Model = { ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }), connection: 'ready', overlay: emptyScreen('activity') }
    let screen = view(model, darkTheme)
    const commands: Array<Command> = []
    const decode = makeInputDecoder()
    assert.include(Canvas.toPlainText(screen.screen), 'nothing yet', 'the activity screen lists nothing in this frame')

    // `w` re-reads the same window at a minimum level and reads no row, so an empty list does not stop it.
    for (const event of decode(charInput('w'))) {
      const next = step(model, { _tag: 'Input', event }, screen.hits)
      model = next.model
      commands.push(...next.commands)
      screen = view(model, darkTheme)
    }

    const ran = commands.find((command): command is Extract<Command, { readonly _tag: 'ScreenAction' }> => command._tag === 'ScreenAction')
    assert.isDefined(ran, 'the key runs the read it names')
    assert.strictEqual(ran?.operation, 'activity.list', 'the read is the one the spec names')
    assert.deepStrictEqual(ran?.input, { since: '7d', level: 'warn' }, 'with the input the spec fills, not a row’s')
  })
})
