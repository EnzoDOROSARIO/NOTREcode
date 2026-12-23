import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Holds screen (VISION 16.40, the TUI half): why the open thread is kept out of auto-archive, one row per plugin that
 * holds unfinished work on it, with the way to release it. `/holds` opens it, Enter reads the whole answer, and nothing
 * here changes the thread: the same read is `notre threads holds` and the agent's `threads.archiveHolds` tool.
 *
 * The hold is real: the scripted model fails the thread's first turn with an `auth` error, so the agent loop's own
 * `finalize` on `threads.archiveHolds` reports it (the case `plugins/agent-loop/test/archive-hold.test.ts` proves at the
 * kernel). The next turn succeeds, and the hold is gone — which is what the second open of the screen shows. Nothing is
 * mocked: the real threads plugin holds the thread and the real agent loop contributes the hold.
 */

/** Thread ids and run ids are minted per run: the snapshots keep the frame's shape, with either folded to `<id>`. */
const clean = (text: string) =>
  text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>').replace(/[0-9a-f]{6,}[0-9a-f-]*…/gu, '<id>…')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'holds' && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** The rows the screen drew: their labels are what a person reads, in the order the plugins answered. */
const rowsOf = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows.map(row => ({ key: row.key, label: row.label, detail: row.detail })) : []

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

const prompt = 'the parser drops the last line'

describe('the holds screen', () => {
  live(
    'says how to open a thread when none is, lists the hold a failed turn leaves, reads it in full and shows the empty answer once a turn succeeds',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = yield* bootedConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ fail: 'auth' }, { text: ['the retry answered'] }],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')

        // No thread open yet: `/holds` is a screen, not an unknown command, and its one row names the way to open a thread.
        yield* term.type('/holds')
        yield* frameMatching(frames, seen => seen.text.includes('/holds') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        // Whatever `/holds` does today: an overlay, or the unknown-command notice. Red on the tree before this screen, where
        // nothing is named `holds` and the ranked list runs the first fuzzy match instead.
        const bare = yield* frameMatching(
          frames,
          // The screen opens on a loading frame with no rows; the answer is the frame its load settled.
          seen =>
            (seen.model.overlay._tag !== 'None' && !(seen.model.overlay._tag === 'Screen' && seen.model.overlay.loading)) ||
            seen.text.includes('unknown command /holds'),
          'what `/holds` does',
        )
        assert.strictEqual(bare.model.overlay._tag === 'Screen' ? bare.model.overlay.id : bare.model.overlay._tag, 'holds', '`/holds` opens the holds screen')
        assert.strictEqual(rowsOf(bare).length, 1, 'one row while no thread is open')
        assert.include(rowsOf(bare)[0]?.label ?? '', 'No thread open')
        assert.include(rowsOf(bare)[0]?.detail ?? '', 'notre threads list', 'the row names the command that opens a thread')
        yield* snapshot('holds-no-thread', bare)

        // A thread is created by its first message, as a person starts one from the composer, and its first turn fails.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* term.type(prompt)
        yield* term.press('return')
        yield* frameMatching(
          frames,
          seen => seen.model.selected !== null && settled(seen) && seen.model.run === null && seen.model.lastRun?.state === 'failed',
          'the thread and its failed turn',
        )
        // SAFETY: `threads.list` answers `{ threads: Thread[] }`; this test reads the one id it created.
        const listed = (yield* connection.invokeEncoded('threads.list', {})) as { readonly threads: ReadonlyArray<{ readonly id: string }> }
        const threadId = listed.threads[0]?.id ?? ''
        assert.notStrictEqual(threadId, '', 'the first message created the thread')

        // `/holds` reads `threads.archiveHolds`: the failed last turn holds the thread, stated by the plugin that knows it.
        yield* term.type('/holds')
        yield* frameMatching(frames, seen => seen.text.includes('/holds') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const held = yield* frameMatching(frames, seen => inScreen(seen) && rowsOf(seen).length === 1, 'the hold of the failed turn')
        assert.include(rowsOf(held)[0]?.label ?? '', 'agent-loop', 'the row names the plugin holding the thread')
        assert.include(rowsOf(held)[0]?.detail ?? '', 'failed', 'the row says why it holds it')
        assert.include(rowsOf(held)[0]?.detail ?? '', 'notre runs inspect', 'the row says how to read the failure')
        yield* snapshot('holds', held)

        // Enter reads the hold in full: what failed, and the one step that releases it.
        yield* term.press('return')
        const read = yield* frameMatching(frames, seen => shows(seen, 'threads.archiveHolds'), 'the holds read in full')
        assert.include(read.text, 'agent-loop', 'the read names the plugin')
        assert.include(read.text, 'notre runs inspect', 'and the way to release the hold')
        yield* snapshot('holds-read', read)

        // The same answer at a wider terminal: both sizes are the recorded evidence.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the holds after the read')
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* snapshot('holds-wide', wide)

        // A turn that succeeds is what releases the hold: the screen reports the checked-empty fact again — no plugin holds
        // it — and promises no archive of its own, because the sweep weighs the setting and live runs beside the holds.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* term.type('try again')
        yield* term.press('return')
        yield* frameMatching(
          frames,
          seen => settled(seen) && seen.model.run === null && seen.model.lastRun?.state === 'completed' && seen.text.includes('the retry answered'),
          'the turn that releases the hold',
        )
        yield* term.resize(80, 24)
        yield* term.type('/holds')
        yield* frameMatching(frames, seen => seen.text.includes('/holds') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const cleared = yield* frameMatching(frames, seen => inScreen(seen) && rowsOf(seen).length === 1, 'the empty answer')
        assert.include(rowsOf(cleared)[0]?.label ?? '', 'No plugin reports an archive hold')
        assert.include(rowsOf(cleared)[0]?.detail ?? '', 'threads.autoArchive', 'the row names what the sweep weighs beside the holds')
        assert.notInclude(rowsOf(cleared)[0]?.detail ?? '', 'archives on its own schedule', 'nothing promises an archive')
        yield* snapshot('holds-empty', cleared)

        // Reading it changed nothing: the same read the screen made still answers no hold.
        // SAFETY: `threads.archiveHolds` answers `{ holds: ArchiveHold[] }`; this test reads how many are left.
        const rest = (yield* connection.invokeEncoded('threads.archiveHolds', { thread: threadId })) as { readonly holds: ReadonlyArray<unknown> }
        assert.deepStrictEqual(rest.holds, [], 'the screen is read-only')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    60_000,
  )
})
