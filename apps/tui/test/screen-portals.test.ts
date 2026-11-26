import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { contribute, definePlugin } from '@maocode/kernel'
import { type Portal, operations as portalOperations, portalsClose, portalsExtend, portalsLink, portalsList, portalsTicket } from '@maocode/portals/contracts'
import { localConnection } from '@maocode/sdk'
import { threadsCreate } from '@maocode/threads/contracts'
import { Effect, Fiber, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { callsUntil, frameMatching } from './screen-frames.ts'

/**
 * The Portals screen (`plans/portals.md` §2.9): the open thread's portals from `portals.list`, `e` to give one another
 * hour (`portals.extend`), `x` twice to close it for every viewer (`portals.close`), `l` for the `mao-portal:` link a
 * teammate attaches (`portals.link`) and `t` for the single-use browser URL (`portals.ticket`). The frames come from the
 * real TUI loop and the real kernel over a local connection: every key press below is one kernel call whose input the
 * real contract validated, recorded by the operation's implementation.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

const portal = (change: Partial<Portal> & Pick<Portal, 'id'>): Portal => ({
  thread: 't-1',
  owner: 'local',
  port: 5173,
  process: 'dev',
  title: 'Web dev server',
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_028_800_000,
  closedAt: null,
  status: 'open',
  ...change,
})

/** Newest first, as `portals.list` answers: two open portals and one that a manager closed. */
const portals: ReadonlyArray<Portal> = [
  portal({ id: 'ptl_b', title: 'Storybook', port: 6006, process: null }),
  portal({ id: 'ptl_a' }),
  portal({ id: 'ptl_c', title: 'Old docs', status: 'closed', closedAt: 1_700_000_050_000 }),
]

/** The real contracts, with an implementation that answers the samples above and records what the TUI really sent. */
const fixture = (calls: Ref.Ref<ReadonlyArray<Call>>, live: Ref.Ref<ReadonlyArray<Portal>>) => {
  const record = (operation: string, input: Schema.Json) => Ref.update(calls, all => [...all, { operation, input }])
  const find = (portals: ReadonlyArray<Portal>, id: string) => portals.find(entry => entry.id === id) ?? portals[0]!
  return definePlugin({
    id: 'portals-fixture',
    version: '0.1.0',
    operations: portalOperations,
    setup: Effect.succeed([
      contribute(portalsList).impl({
        name: 'portals-fixture',
        run: input =>
          Effect.andThen(
            record('portals.list', input),
            Effect.map(Ref.get(live), portals => [...portals]),
          ),
      }),
      contribute(portalsExtend).impl({
        name: 'portals-fixture',
        run: input =>
          Effect.andThen(
            record('portals.extend', input),
            Ref.modify(live, portals => {
              const extended = { ...find(portals, input.portal) }
              const next = { ...extended, expiresAt: extended.expiresAt + input.ttlSeconds * 1_000 }
              return [next, portals.map(entry => (entry.id === next.id ? next : entry))]
            }),
          ),
      }),
      contribute(portalsClose).impl({
        name: 'portals-fixture',
        run: input =>
          Effect.andThen(
            record('portals.close', input),
            Ref.modify(live, portals => {
              const closed = { ...find(portals, input.id), status: 'closed' as const, closedAt: 1_700_000_200_000 }
              return [closed, portals.map(entry => (entry.id === closed.id ? closed : entry))]
            }),
          ),
      }),
      contribute(portalsLink).impl({
        name: 'portals-fixture',
        run: input => Effect.andThen(record('portals.link', input), Effect.succeed({ link: `mao-portal:${input.id}` })),
      }),
      contribute(portalsTicket).impl({
        name: 'portals-fixture',
        run: input => Effect.andThen(record('portals.ticket', input), Effect.succeed({ url: `http://127.0.0.1:41234/__mao_portal/enter?t=${input.id}` })),
      }),
    ]),
  })
}

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

/** No thread prompt, so the frame is settled once the runtime answered: nothing else fills the status line. */
const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'portals' && seen.text.includes('Web dev server') && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI drew a frame, which is the signal a wait needs, so no timer here races it. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the portals screen', () => {
  live(
    'lists the open thread’s portals by status, extends one, closes one after a second press, and hands out its link',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const live = yield* Ref.make<ReadonlyArray<Portal>>(portals)
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [fixture(calls, live)],
        })
        yield* Effect.addFinalizer(() => connection.close)
        const thread = yield* connection.invoke(threadsCreate, { title: 'Portals screen' })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready' && seen.text.includes('Portals screen'), 'the sidebar thread')

        // Two shift+tabs reach the sidebar; Enter opens the thread whose portals the screen reads.
        yield* term.press('shift+tab', 'shift+tab', 'return')
        yield* frameMatching(frames, seen => seen.model.selected === thread.id, 'the opened thread')
        yield* term.type('/portals')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen, 'the portal rows')
        assert.include(opened.text, 'Portals · open · 3', 'the title names the section Tab is in and the row count')
        assert.include(opened.text, '● Web dev server', 'an open portal comes first')
        assert.include(opened.text, 'open · 127.0.0.1:5173 · expires 2023-11-15 06:13')
        assert.include(opened.text, '■ Old docs', 'a closed portal is in its own section')
        assert.include(opened.text, '[e] Extend 1 h  [x] Close twice  [l] Link  [t] Browser link  [esc] close')
        assert.deepStrictEqual(yield* Ref.get(calls), [{ operation: 'portals.list', input: { thread: thread.id } }])
        yield* snapshot('portals', opened)

        // `e` gives the selected portal another hour from now; the list reloads with the later expiry.
        const beforeExtend = (yield* Ref.get(calls)).length
        yield* term.type('e')
        yield* callsUntil(calls, beforeExtend + 2, 'portals.extend and the reload')
        assert.deepStrictEqual((yield* Ref.get(calls)).slice(beforeExtend), [
          { operation: 'portals.extend', input: { portal: 'ptl_b', ttlSeconds: 3_600 } },
          { operation: 'portals.list', input: { thread: thread.id } },
        ])
        const extended = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('expires 2023-11-15 07:13'), 'the extended expiry')
        yield* snapshot('portals-extended', extended)

        // `l` reads the link a teammate attaches with `mao portals attach`.
        yield* term.type('l')
        const linked = yield* frameMatching(frames, seen => shows(seen, 'mao-portal:ptl_b'), 'the attach link')
        assert.include(linked.text, 'mao portals attach mao-portal:ptl_b')
        yield* snapshot('portals-link', linked)

        // Esc goes back to the screen; `t` mints the single-use browser URL and says how long it lives.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.type('t')
        const ticketed = yield* frameMatching(frames, seen => shows(seen, '__mao_portal/enter'), 'the browser link')
        assert.include(ticketed.text, 'single use, valid 60 seconds')
        yield* snapshot('portals-ticket', ticketed)

        // `x` arms the close, and only the second press runs it with the confirmation the contract needs.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the ticket')
        const beforeClose = (yield* Ref.get(calls)).length
        yield* term.type('x')
        const armed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming === 'x',
          'the armed close',
        )
        assert.include(armed.text, 'press x again to run it')
        assert.strictEqual((yield* Ref.get(calls)).length, beforeClose, 'the first press runs nothing')
        yield* snapshot('portals-armed', armed)
        yield* term.type('x')
        yield* callsUntil(calls, beforeClose + 2, 'portals.close and the reload')
        assert.deepStrictEqual((yield* Ref.get(calls)).slice(beforeClose), [
          { operation: 'portals.close', input: { id: 'ptl_b', confirm: true } },
          { operation: 'portals.list', input: { thread: thread.id } },
        ])

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop: about 3 s here, more when the machine is loaded.
    30_000,
  )
})
