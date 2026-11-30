import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { Effect, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * A key pressed on the triggers screen's own row (quality session P29, the TUI on Linux): `/triggers` on a fresh
 * installation lists one row that says how to make a trigger, and every one of its keys decodes that row as a trigger.
 * Today the answer under the list is `the operation output does not match the screen: SchemaError(Missing key  at
 * ["id"])` — kernel jargon, no next step, and the line replaces the key footer. Each key answers with the sentence a
 * person can act on instead.
 */

const settled = (seen: Seen) => seen.model.connection === 'ready'
const errorOf = (seen: Seen, id: string): string | null =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === id ? seen.model.overlay.error : null
const inScreen = (seen: Seen, id: string) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === id && !seen.model.overlay.loading && seen.model.tools !== null && settled(seen)
const showsError = (seen: Seen, id: string) => inScreen(seen, id) && (errorOf(seen, id) ?? '') !== ''
/** The sentence a key left under the list: the screen's own answer, once the call it tried is done. */
const answer = (frames: Frames) => frameMatching(frames, seen => showsError(seen, 'triggers'), 'the answer under the list')

type Term = Effect.Success<ReturnType<typeof makeTestTerminal>>
type Frames = Effect.Success<typeof makeFrames>

/** `/triggers` typed in the composer, run, and the screen it opened once it loaded its rows. */
const open = (term: Term, frames: Frames) =>
  Effect.gen(function* () {
    yield* term.type('/triggers')
    yield* frameMatching(frames, seen => seen.text.includes('/triggers') && seen.model.focus === 'composer', 'the slash row')
    yield* term.press('return')
    return yield* frameMatching(frames, seen => inScreen(seen, 'triggers'), 'the triggers screen')
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** Every built-in the TUI boots but the one this session never needs: a fresh installation lists no trigger at all. */
const config = { plugins: { builtin: { inbox: { enabled: false } } } }

describe('a key pressed on the triggers screen when nothing is scheduled', () => {
  live(
    'history, enable, fire and remove each answer with what to do, not with a decode error',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'] })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
        yield* frameMatching(frames, settled, 'the ready runtime')

        const listed = yield* open(term, frames)
        assert.include(listed.text, 'No trigger yet', 'the screen holds the row that says how to make one')

        // Enter asks for the fires of the picked trigger: there is none to pick.
        yield* term.press('return')
        const history = yield* answer(frames)
        const missing = errorOf(history, 'triggers') ?? ''
        assert.notInclude(missing, 'does not match the screen', 'the answer is not the decoder talking')
        assert.notInclude(missing, 'SchemaError', 'and it names no schema')
        assert.include(missing, 'no trigger', 'it says there is no trigger yet')
        assert.include(missing, 'mao triggers create', 'and names the command that makes one')

        // Every other key asks twice: the first press arms the row, the second runs it.
        for (const key of ['e', 'f', 'x']) {
          yield* term.press('escape')
          yield* open(term, frames)
          yield* term.type(key)
          const arming = yield* frameMatching(frames, seen => inScreen(seen, 'triggers') && seen.text.includes(`press ${key} again`), `the armed ${key}`)
          assert.include(arming.text, 'any other key cancels')
          yield* term.type(key)
          const answered = yield* answer(frames)
          const said = errorOf(answered, 'triggers') ?? ''
          assert.notInclude(said, 'does not match the screen', `the ${key} answer is not the decoder talking`)
          assert.include(said, 'no trigger', `the ${key} answer says there is no trigger yet`)
        }
      }),
    20_000,
  )
})
