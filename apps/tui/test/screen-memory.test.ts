import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { localConnection } from '@notrecode/sdk'
import { Effect, Fiber, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Memory screen (VISION 3.24, the TUI half): the notes a future thread could not cheaply rediscover. `/memory` lists
 * them newest first under the scope each one lives in, `/` narrows that list in place through `memory.search`, `n`
 * writes one and `x` archives one after a second press. Nothing is mocked: the real memory plugin answers over SQLite, and the notes this test reads were written
 * through the same `memory.note` the form calls.
 */

/**
 * Note ids and write times are minted per run: the snapshots keep the frame's shape, with those folded to `<id>` and
 * `<time>`.
 */
const clean = (text: string) =>
  text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/[0-9a-f]{6,}[0-9a-f-]*…/gu, '<id>…')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/gu, '<time>')
    .replace(/\b\d{13}\b/gu, '<time>')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'memory' && seen.model.overlay.rows.length >= 1 && settled(seen)
const inForm = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpForm' && seen.model.overlay.tool.operation === operation && settled(seen)
/** The Memory overlay itself: `/` narrows it in place, so the filter is typed into the same screen. */
const memory = (seen: Seen) => (seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'memory' ? seen.model.overlay : undefined)
const shows = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

const kubernetes = 'Deploys go through the kubernetes overlay chart.'
const sourdough = 'The sourdough starter needs a twelve hour proof.'
const reminder = 'Pnpm 12 needs a frozen lockfile in a detached checkout.'

describe('the memory screen', () => {
  live(
    'lists the notes by scope, narrows them with a filter, writes one and archives one after a second press',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({ home, project: null, capabilities: ['memory'] })
        yield* Effect.addFinalizer(() => connection.close)
        // Two notes written through the operation the form calls; the project one is older, so it is the second row.
        yield* connection.invokeEncoded('memory.note', { scope: 'project', kind: 'project', text: kubernetes })
        yield* connection.invokeEncoded('memory.note', { scope: 'personal', kind: 'user', text: sourdough })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, settled, 'the ready runtime')
        yield* term.type('/memory')
        // The palette and the slash rows need the exposed operations, which arrive after the first frame.
        yield* frameMatching(frames, seen => seen.text.includes('/memory') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const shown = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.tools !== null, 'the memory screen')
        assert.include(shown.text, 'Memory · personal · 2', 'the header names the first section and how many notes are listed')
        assert.include(shown.text, `◇ ${sourdough.slice(0, 20)}`, 'the personal note opens the list')
        assert.include(shown.text, `◇ ${kubernetes.slice(0, 20)}`, 'the project note follows it')
        assert.include(shown.text, 'user · personal', 'each row says what the note is and where it lives')
        assert.include(shown.text, 'project · project')
        assert.include(shown.text, '[n] Add a note  [x] Archive twice  [/] filter  [esc] close', 'every key the screen answers is in the footer')
        yield* snapshot('memory', shown)

        // `n` opens the note form on the real operation; Enter runs it once and the note it wrote comes back.
        yield* term.type('n')
        const form = yield* frameMatching(frames, seen => inForm(seen, 'memory.note'), 'the note form')
        assert.include(form.text, 'memory.note')
        yield* snapshot('memory-note-form', form)
        // The caret opens after the first brace; end then two lefts puts it between the quotes of the empty text.
        yield* term.press('end', 'left', 'left')
        yield* term.type(reminder)
        yield* term.press('return')
        const wrote = yield* frameMatching(frames, seen => shows(seen, 'memory.note'), 'the write result')
        assert.include(wrote.text, reminder, 'the result is the note the kernel stored')
        yield* snapshot('memory-note', wrote)

        // The reload after the write lists three notes, the newest first.
        yield* term.press('escape')
        yield* term.type('/memory')
        yield* frameMatching(frames, seen => seen.text.includes('/memory') && seen.model.focus === 'composer', 'the slash row again')
        yield* term.press('return')
        const listed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rows.length === 3,
          'the three notes',
        )
        assert.include(listed.text, `◇ ${reminder.slice(0, 20)}`, 'the note just written is on the screen')
        assert.include(listed.text, 'Memory · personal · 3', 'the written note joined the project section')

        // `/` narrows the same screen through memory.search: the answer stays a list, and esc brings all three back.
        yield* term.type('/')
        yield* frameMatching(frames, seen => memory(seen)?.filtering === true, 'the filter line')
        yield* term.type('kubernetes')
        const hits = yield* frameMatching(frames, seen => memory(seen)?.query.text === 'kubernetes' && memory(seen)?.rows.length === 1, 'the filtered list')
        assert.include(hits.text, 'kubernetes', 'the note that matches is the only row')
        assert.notInclude(hits.text, 'sourdough', 'a note that does not match is narrowed out')
        assert.match(hits.text, /Memory · project · 1/u, 'the header counts what the query kept')
        yield* term.press('escape')
        yield* frameMatching(frames, seen => memory(seen)?.rows.length === 3 && memory(seen)?.filtering === false, 'the whole list again')

        // `x` asks first, runs nothing on the first press, and archives the note on the second — a filtered note too: the
        // query narrows the written note to the one row, Enter keeps that answer and leaves the line to the screen's keys.
        yield* term.type('/')
        yield* frameMatching(frames, seen => memory(seen)?.filtering === true, 'the filter line again')
        yield* term.type('frozen')
        yield* frameMatching(frames, seen => memory(seen)?.query.text === 'frozen' && memory(seen)?.rows.length === 1, 'the written note alone')
        yield* term.press('return')
        yield* frameMatching(frames, seen => memory(seen)?.filtering === false && memory(seen)?.rows.length === 1, 'the kept filter')
        yield* term.type('x')
        const armed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === 'x',
          'the armed archive',
        )
        assert.include(armed.text, 'press x again to run it · any other key cancels')
        // SAFETY: `memory.list` answers an array of notes; this test counts them and looks for one text.
        const before = (yield* connection.invokeEncoded('memory.list', {})) as ReadonlyArray<{ readonly text: string }>
        assert.strictEqual(before.length, 3, 'the first press archived nothing')
        yield* snapshot('memory-archive-armed', armed)

        yield* term.type('x')
        const forgotten = yield* frameMatching(
          frames,
          seen => seen.model.overlay._tag === 'OpResult' && seen.text.includes('archived: ') && settled(seen),
          'the archive result',
        )
        assert.include(forgotten.text, 'memory.archive', 'the result names the operation it ran')
        yield* snapshot('memory-archived', forgotten)

        // Esc goes back to the list, which reloads without the note the archive reported.
        yield* term.press('escape')
        const shortened = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rows.length === 2,
          'the list without the archived note',
        )
        assert.notInclude(shortened.text, reminder.slice(0, 20), 'the archived note left the screen')
        // SAFETY: the same `memory.list` output, read once more: the note left the active list, not just the frame.
        const after = (yield* connection.invokeEncoded('memory.list', {})) as ReadonlyArray<{ readonly text: string }>
        assert.deepStrictEqual(
          after.map(note => note.text).toSorted(),
          [kubernetes, sourdough].toSorted(),
          'the note is archived and the other two are untouched',
        )

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    60_000,
  )

  live(
    'narrows the list in place with / and Esc brings the whole list back',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({ home, project: null, capabilities: ['memory'] })
        yield* Effect.addFinalizer(() => connection.close)
        yield* connection.invokeEncoded('memory.note', { scope: 'project', kind: 'project', text: kubernetes })
        yield* connection.invokeEncoded('memory.note', { scope: 'personal', kind: 'user', text: sourdough })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, settled, 'the ready runtime')
        yield* term.type('/memory')
        yield* frameMatching(frames, seen => seen.text.includes('/memory') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        yield* frameMatching(frames, inScreen, 'the memory screen')

        // `/` narrows the overlay that is already open: the rows stay under the line while the query is typed.
        yield* term.type('/')
        const line = yield* frameMatching(frames, seen => memory(seen)?.filtering === true, 'the filter line')
        assert.strictEqual(memory(line)?.rows.length, 2, 'the whole list stays under the line')
        assert.include(line.text, 'type to narrow · enter keeps it · esc clears', 'the line says how it behaves')

        yield* term.type('kubernetes')
        const narrowed = yield* frameMatching(
          frames,
          seen => memory(seen)?.query.text === 'kubernetes' && memory(seen)?.rows.length === 1,
          'the one note that matches',
        )
        assert.strictEqual(memory(narrowed)?.id, 'memory', 'the query narrows the same overlay instead of opening a form')
        assert.match(narrowed.text, /\/ kubernetes/u, 'the query sits on the line above the rows')
        assert.match(narrowed.text, /Memory · project · 1/u, 'the header counts what the query kept')
        assert.include(narrowed.text, kubernetes.slice(0, 20), 'the note that matches is on the list')
        yield* snapshot('memory-filtered', narrowed)

        // Esc clears the query and leaves the screen open on every note, so a mistyped filter is one key from the list.
        yield* term.press('escape')
        const cleared = yield* frameMatching(frames, seen => memory(seen)?.rows.length === 2 && memory(seen)?.filtering === false, 'the whole list again')
        assert.strictEqual(memory(cleared)?.query.text, '', 'esc emptied the query')
        assert.match(cleared.text, /Memory · personal · 2/u, 'both notes are listed again')
        assert.include(cleared.text, '/ filter', 'the line offers the key that narrows it')

        // A query nothing matches says so, and `x` on that hint asks for no note: the store is untouched.
        yield* term.type('/')
        yield* frameMatching(frames, seen => memory(seen)?.filtering === true, 'the filter line again')
        yield* term.type('zzz')
        const none = yield* frameMatching(frames, seen => memory(seen)?.query.text === 'zzz' && memory(seen)?.rows.length === 1, 'the no-match hint')
        assert.include(none.text, 'No note matches')
        assert.include(none.text, 'esc clears the filter')
        yield* snapshot('memory-no-match', none)
        // Enter keeps the empty answer so the screen's own keys act on it: `x` runs nothing on a row that names no note,
        // and refuses on its first press without asking to confirm.
        yield* term.press('return')
        yield* frameMatching(frames, seen => memory(seen)?.filtering === false && memory(seen)?.rows.length === 1, 'the kept empty answer')
        yield* term.type('x')
        const refused = yield* frameMatching(frames, seen => (memory(seen)?.error ?? '') !== '', 'the refusal on the empty answer')
        assert.isNull(memory(refused)?.confirming ?? null, 'a refused archive never arms')
        // SAFETY: `memory.list` answers an array of notes; this test counts them and looks for the two texts.
        const kept = (yield* connection.invokeEncoded('memory.list', {})) as ReadonlyArray<{ readonly text: string }>
        assert.deepStrictEqual(kept.map(note => note.text).toSorted(), [sourdough, kubernetes].toSorted(), 'x on the hint archived nothing')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop: about 2 s here, more when the machine is loaded.
    30_000,
  )
})
