import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * A key pressed on the tasks screen's own row (quality session P29, the TUI on Linux): `/tasks` with nothing published
 * lists one row that says how to publish the first task, and every key sends it as a task id. Today `c` leaves
 * `tasks.claim failed / Expected a value with a length of at least 1 / at ["task"] → Pass input matching the tasks.claim
 * input Schema` in an overlay — the kernel's validation, for a row that never claimed to be a task. Each key answers
 * with what a person can do instead.
 */

const settled = (seen: Seen) => seen.model.connection === 'ready'
const errorOf = (seen: Seen, id: string): string | null =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === id ? seen.model.overlay.error : null
const inScreen = (seen: Seen, id: string) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === id && !seen.model.overlay.loading && seen.model.tools !== null && settled(seen)
/** The answer a key left: the screen's own error line, or the overlay an operation failure opened over it. */
const answered = (seen: Seen, id: string) =>
  (seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === id && (errorOf(seen, id) ?? '') !== '') ||
  (seen.model.overlay._tag === 'OpResult' && seen.text.includes('failed'))
const said = (seen: Seen, id: string) => errorOf(seen, id) ?? seen.text

type Term = Effect.Success<ReturnType<typeof makeTestTerminal>>
type Frames = Effect.Success<typeof makeFrames>

/** `/tasks` typed in the composer, run, and the screen it opened once it loaded its rows. */
const open = (term: Term, frames: Frames) =>
  Effect.gen(function* () {
    yield* term.type('/tasks')
    yield* frameMatching(frames, seen => seen.text.includes('/tasks') && seen.model.focus === 'composer', 'the slash row')
    yield* term.press('return')
    return yield* frameMatching(frames, seen => inScreen(seen, 'tasks'), 'the tasks screen')
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The task-collab built-in is off by default, like the backlog it reads: both are enabled, and nothing is published. */
const config = { plugins: { builtin: { inbox: { enabled: false }, backlog: { enabled: true }, 'task-collab': { enabled: true } } } }

describe('a key pressed on the tasks screen when nothing is published', () => {
  live(
    'claim, receipts and detail each answer with what to do, not with a rejected task id',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = yield* bootedConnection({ home, project: null, capabilities: ['models', 'agent-loop'] })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
        yield* frameMatching(frames, settled, 'the ready runtime')

        const listed = yield* open(term, frames)
        assert.include(listed.text, 'no tasks published', 'the screen holds the row that says what publishes one')

        // `c` claims the picked task; there is none to pick.
        yield* term.type('c')
        const claimed = yield* frameMatching(frames, seen => answered(seen, 'tasks'), 'the answer under the list')
        const claim = said(claimed, 'tasks')
        assert.notInclude(claim, 'Expected a value with a length of at least 1', 'the answer is not the decoder validating a task id')
        assert.notInclude(claim, 'input Schema', 'and names no schema')
        assert.include(claim, 'nothing is published', 'it says nothing is published yet')
        assert.include(claim, 'tasks.publish', 'and names the command that publishes one')

        // `r` lists the receipts of the picked task and Enter reads it: both act on the same missing task.
        for (const key of ['r', 'return']) {
          yield* term.press('escape')
          yield* open(term, frames)
          if (key === 'return') yield* term.press(key)
          else yield* term.type(key)
          const frame = yield* frameMatching(frames, seen => answered(seen, 'tasks'), `the ${key} answer`)
          const text = said(frame, 'tasks')
          assert.notInclude(text, 'input Schema', `the ${key} answer names no schema`)
          assert.include(text, 'nothing is published', `the ${key} answer says nothing is published yet`)
        }
      }),
    20_000,
  )
})
