import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Plan screen (TUI parity for the pinned step, VISION 3.24): a `/plan` screen listing the open thread's steps, one row
 * each, with the glyph of its status, its content and how long it took, under the plan's own `Step 2 of 3` header. Enter
 * reads the plan in full; nothing here changes it, because the agent writes the plan with `todos.write` and this screen
 * only reads `todos.get`. With no thread open, the one row names the command that opens one. Nothing is mocked: the real
 * agent-plan plugin answers and the real threads plugin holds the thread.
 */

/** Thread ids are minted per run: the snapshots keep the frame's shape, with ids folded to `<id>`. */
const clean = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'plan' && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** The rows the screen drew: their labels are what a person reads, in the plan's own order. */
const rowsOf = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows.map(row => ({ key: row.key, label: row.label, detail: row.detail })) : []

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

const prompt = 'the parser drops the last line'

describe('the plan screen', () => {
  live(
    'lists the open thread’s steps with their glyph and time, says where to open a thread when none is, and reads them in full',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = yield* bootedConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['noted'] }],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')

        // No thread open yet: `/plan` is a screen, not an unknown command, and its one row names the way to open a thread.
        yield* term.type('/plan')
        yield* frameMatching(frames, seen => seen.text.includes('/plan') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        // Whatever `/plan` does today: an overlay, or the unknown-command notice. Red on the tree before this screen, where
        // nothing is named `plan` and the ranked list runs the first fuzzy match instead.
        const bare = yield* frameMatching(
          frames,
          // The screen opens on a loading frame with no rows; the answer is the frame its load settled.
          seen =>
            (seen.model.overlay._tag !== 'None' && !(seen.model.overlay._tag === 'Screen' && seen.model.overlay.loading)) ||
            seen.text.includes('unknown command /plan'),
          'what `/plan` does',
        )
        assert.strictEqual(bare.model.overlay._tag === 'Screen' ? bare.model.overlay.id : bare.model.overlay._tag, 'plan', '`/plan` opens the plan screen')
        assert.strictEqual(rowsOf(bare).length, 1, 'one row while no thread is open')
        assert.include(rowsOf(bare)[0]?.label ?? '', 'No thread open')
        assert.include(rowsOf(bare)[0]?.detail ?? '', 'shift+tab', 'the row names the in-app way to open a thread')
        yield* snapshot('plan-no-thread', bare)

        // A thread is created by its first message, as a person starts one from the composer.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* term.type(prompt)
        yield* term.press('return')
        yield* frameMatching(
          frames,
          seen => seen.model.selected !== null && settled(seen) && seen.model.run === null && seen.text.includes('✓ done'),
          'the thread and its settled turn',
        )
        // SAFETY: `threads.list` answers `{ threads: Thread[] }`; this test reads the one id it created.
        const listed = (yield* connection.invokeEncoded('threads.list', {})) as { readonly threads: ReadonlyArray<{ readonly id: string }> }
        const threadId = listed.threads[0]?.id ?? ''
        assert.notStrictEqual(threadId, '', 'the first message created the thread')

        // The thread has no plan yet: one row says so rather than an empty box.
        yield* term.type('/plan')
        yield* frameMatching(frames, seen => seen.text.includes('/plan') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const empty = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rows.length === 1,
          'the empty plan',
        )
        assert.include(rowsOf(empty)[0]?.label ?? '', 'No plan yet')
        assert.include(rowsOf(empty)[0]?.detail ?? '', 'todos_write', 'the row names the operation that writes one')

        // The agent records the plan twice, as it works: the first step finishes and the second starts.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* connection.invokeEncoded('todos.write', {
          threadId,
          todos: [
            { content: 'read the streaming parser', status: 'in_progress' },
            { content: 'fix the line buffering', status: 'pending' },
            { content: 'run the parser tests', status: 'pending' },
          ],
        })
        yield* connection.invokeEncoded('todos.write', {
          threadId,
          todos: [
            { content: 'read the streaming parser', status: 'completed' },
            { content: 'fix the line buffering', status: 'in_progress' },
            { content: 'run the parser tests', status: 'pending' },
          ],
        })

        // `/plan` reads `todos.get`: one row per step, the header says where the plan stands.
        yield* term.type('/plan')
        yield* frameMatching(frames, seen => seen.text.includes('/plan') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const steps = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rows.length === 3,
          'the three steps',
        )
        assert.deepStrictEqual(
          rowsOf(steps).map(row => row.label),
          ['✓ read the streaming parser', '◐ fix the line buffering', '○ run the parser tests'],
          'each step carries its own status glyph, in the plan’s order',
        )
        assert.include(steps.text, 'Step 2 of 3', 'the header says where the plan stands')
        assert.include(rowsOf(steps)[0]?.detail ?? '', '0s', 'a finished step says how long it took')
        assert.include(rowsOf(steps)[1]?.detail ?? '', 'running', 'the active step is running')
        assert.include(rowsOf(steps)[2]?.detail ?? '', 'not started', 'a pending step says so')
        yield* snapshot('plan-steps', steps)

        // Enter reads the plan in full: what each step is, where it stands and how long it took.
        yield* term.press('return')
        const read = yield* frameMatching(frames, seen => shows(seen, 'todos.get'), 'the plan read in full')
        assert.include(read.text, 'Step 2 of 3', 'the read states where the plan stands')
        assert.include(read.text, 'read the streaming parser', 'every step is in the read')
        assert.include(read.text, 'run the parser tests', 'the pending step too')
        yield* snapshot('plan-read', read)

        // The same plan at a wider terminal: both sizes are the recorded evidence.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the plan after the read')
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* snapshot('plan-wide', wide)

        // Reading it changed nothing: the plan still holds the two writes the agent made.
        // SAFETY: `todos.get` answers a `PlanView`; this test reads the count of writes behind it.
        const plan = (yield* connection.invokeEncoded('todos.get', { threadId })) as { readonly writes: number; readonly label: string }
        assert.strictEqual(plan.writes, 2, 'the screen is read-only')
        assert.strictEqual(plan.label, 'Step 2 of 3')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    60_000,
  )
})
