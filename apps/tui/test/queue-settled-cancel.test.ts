import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { localConnection } from '@maocode/sdk'
import { Effect, Fiber, FileSystem, Path, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Paint } from '../src/render/paint.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { callsUntil, frameMatching } from './screen-frames.ts'

/**
 * `t` on a settled Landing queue entry (work order GG18): the screen answers with the entry's own state and the way back
 * into the line, instead of asking the kernel to cancel a landing that already happened. `integrations.cancel` refuses a
 * settled entry itself and keeps doing so — a row can settle between the two presses, so the screen's answer is the first
 * guard, never the only one. A queued row keeps the two-press cancel the screen had: one press asks, the second calls it.
 *
 * The rows come from a fixture standing in for the store, as in `screen-queue.test.ts` (`batch.system.test.ts` proves the
 * real store against real jj repositories); what this test pins is the screen's own answer and the calls its key makes.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

/** One entry as `integrations.list` answers it: the whole entry, of which the row reads a subset. */
const Entry = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  project: Schema.String,
  base: Schema.String,
  target: Schema.String,
  status: Schema.Literals(['queued', 'running', 'landed', 'conflicted', 'refused', 'skipped', 'failed', 'cancelled']),
  attempts: Schema.Int,
  runId: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  requestedBy: Schema.Struct({ id: Schema.String, kind: Schema.String, installation: Schema.NullOr(Schema.String) }),
  enqueuedAt: Schema.Int,
  startedAt: Schema.NullOr(Schema.Int),
  settledAt: Schema.NullOr(Schema.Int),
  checkRunId: Schema.NullOr(Schema.String),
  conflicts: Schema.Array(Schema.String),
  failedChecks: Schema.Array(Schema.String),
  note: Schema.NullOr(Schema.String),
})
type Entry = Schema.Schema.Type<typeof Entry>

/** Fixed, so the frames read the same on any day this suite runs: a row older than a day prints that date. */
const queuedAt = 1_767_225_600_000

/** The entry that already landed: its landing happened, so there is nothing left for `t` to call off. */
const landed: Entry = {
  id: 'int_1a2b3c4d5e6f7g8h',
  thread: '6b1d0f2a-1c3e-4f5a-8b7c-9d0e1f2a3b4c',
  project: 'acme',
  base: 'main',
  target: 'acme#main',
  status: 'landed',
  attempts: 1,
  runId: 'run-4f5a6b7c-8d9e',
  description: null,
  requestedBy: { id: 'alice', kind: 'human', installation: null },
  enqueuedAt: queuedAt,
  startedAt: queuedAt + 60_000,
  settledAt: queuedAt + 900_000,
  checkRunId: 'check-1',
  conflicts: [],
  failedChecks: [],
  note: null,
}

/** The entry still in line: the two-press cancel stays, and its second press names exactly this id. */
const waiting: Entry = {
  ...landed,
  id: 'int_2b3c4d5e6f7g8h9a',
  thread: 'aa11bb22-cc33-4d44-8e55-ff66aa77bb88',
  status: 'queued',
  attempts: 0,
  runId: null,
  enqueuedAt: queuedAt + 120_000,
  startedAt: null,
  settledAt: null,
  checkRunId: null,
}

const entries = [landed, waiting]

/** The entry a cancel answered for, settled cancelled: the store answers the id it was given, never a neighbour's. */
const cancelledOf = (id: string): Entry => ({
  ...(entries.find(entry => entry.id === id) ?? waiting),
  status: 'cancelled',
  settledAt: queuedAt + 3_600_000,
})

/**
 * The real contracts over the entries a store holds, every call recorded, so the test reads the calls the screen made and
 * a row can settle between the screen's two presses: the store is the queue, not the snapshot the screen loaded.
 */
const queueFixture = (calls: Ref.Ref<ReadonlyArray<Call>>, store: Ref.Ref<ReadonlyArray<Entry>>) => {
  const record = (operation: string, input: Schema.Json) => Ref.update(calls, all => [...all, { operation, input }])
  return definePlugin({
    id: 'queue-fixture',
    version: '0.1.0',
    operations: [integrationsList, integrationsCancel],
    setup: Effect.succeed([
      contribute(integrationsList).impl({
        name: 'queue-fixture',
        run: input => Effect.andThen(record('integrations.list', input), Ref.get(store)),
      }),
      contribute(integrationsCancel).impl({
        name: 'queue-fixture',
        run: input => Effect.andThen(record('integrations.cancel', input), Effect.succeed(cancelledOf(input.id))),
      }),
    ]),
  })
}

const integrationsList = defineOperation({
  id: 'integrations.list',
  kind: 'query',
  description: 'Queued and settled integrations in queue order. Read-only.',
  input: Schema.Struct({
    thread: Schema.optionalKey(Schema.String),
    target: Schema.optionalKey(Schema.String),
    status: Schema.optionalKey(Schema.Array(Schema.String)),
    limit: Schema.optionalKey(Schema.Int),
  }),
  output: Schema.Array(Entry),
})

const integrationsCancel = defineOperation({
  id: 'integrations.cancel',
  kind: 'mutation',
  description: 'Cancels one queued or running integration. Runs only when the user asked.',
  input: Schema.Struct({ id: Schema.String }),
  output: Entry,
})

/** The cancels among the calls: the one thing `/queue` writes, so a count of reads never stands in for it. */
const cancels = (all: ReadonlyArray<Call>) => all.filter(call => call.operation === 'integrations.cancel')

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'queue' && seen.model.overlay.rows.length === entries.length && settled(seen)

const artifacts = process.env['MAOCODE_SCREENSHOTS'] === '1'

/** The frames, under the order's own directory: `apps/tui/artifacts/g2-queue-cancel/`. */
const capture = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (!artifacts) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'g2-queue-cancel')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(directory, `${name}-${seen.model.width}x${seen.model.height}.txt`), `${seen.text}\n`)
    const colored = Paint.frame({ previous: undefined, next: view(seen.model, darkTheme).screen, depth: 'truecolor', cursor: null })
    yield* fs.writeFileString(path.join(directory, `${name}-${seen.model.width}x${seen.model.height}.ansi`), `${colored}\n`)
  })

/** The row an armed action points at: the confirmation the screen's first press draws. */
const armedOn = (id: string) => (seen: Seen) => {
  const overlay = seen.model.overlay
  return overlay._tag === 'Screen' && overlay.id === 'queue' && overlay.confirming?.row === id
}

/** The screen with the cursor on the row at `index`: the moves that make a row the one its key acts on. */
const onRow = (index: number) => (seen: Seen) => {
  const overlay = seen.model.overlay
  return overlay._tag === 'Screen' && overlay.id === 'queue' && overlay.index === index
}

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

describe('the landing queue screen’s cancel key', () => {
  live(
    'refuses a landed entry with its state and the way back into the line, and still cancels a queued one',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const store = yield* Ref.make<ReadonlyArray<Entry>>(entries)
        const home = yield* scratchHome(config)
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['noted'] }],
          plugins: [queueFixture(calls, store)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, settled, 'the ready connection')

        yield* term.type('/queue')
        yield* frameMatching(frames, seen => seen.text.includes('/queue') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const listed = yield* frameMatching(frames, inScreen, 'the landing queue')
        assert.include(listed.text, '✓ 6b1d0f2a landed', 'the settled entry is the first row')
        assert.include(listed.text, '◌ aa11bb22 queued', 'the queued entry is the second')

        // A queued entry keeps the two-press cancel: the first press only arms, the second calls it for that exact id.
        yield* term.press('down')
        yield* frameMatching(frames, onRow(1), 'the queued row')
        yield* term.type('t')
        const armed = yield* frameMatching(frames, armedOn(waiting.id), 'the cancel confirmation on the queued row')
        assert.deepStrictEqual(cancels(yield* Ref.get(calls)), [], 'the first press on a queued entry cancels nothing')
        yield* capture('queue-queued-cancel-armed', armed)

        yield* term.type('t')
        yield* callsUntil(calls, 2, 'integrations.cancel')
        assert.deepStrictEqual((yield* Ref.get(calls)).at(-1), { operation: 'integrations.cancel', input: { id: waiting.id } })
        const answered = yield* frameMatching(frames, seen => seen.model.overlay._tag === 'OpResult' && seen.text.includes('cancelled'), 'the cancel result')
        assert.include(answered.text, `cancelled ${waiting.id.slice(0, 8)} for thread ${waiting.thread}`)
        yield* capture('queue-queued-cancelled', answered)

        // Back on the list, the cursor sits where it was: up to the settled entry, whose first press arms as any row's
        // does — the confirmation is the screen's own, and asking cancels nothing.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the list again')
        yield* term.press('up')
        yield* frameMatching(frames, onRow(0), 'the landed row')
        yield* term.type('t')
        yield* frameMatching(frames, armedOn(landed.id), 'the cancel confirmation on the landed row')
        assert.deepStrictEqual(
          cancels(yield* Ref.get(calls)),
          [{ operation: 'integrations.cancel', input: { id: waiting.id } }],
          'closing the result and arming on a settled row send nothing new',
        )

        // The second press would cancel a landing that already happened: the screen answers instead of calling the kernel.
        yield* term.type('t')
        const refused = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('already landed'), 'the landed entry refusal')
        assert.include(refused.text, 'already landed', 'the answer names the state the row settled in')
        assert.include(refused.text, 'mao integrations enqueue', 'and the command that queues the thread again')
        assert.deepStrictEqual(
          cancels(yield* Ref.get(calls)),
          [{ operation: 'integrations.cancel', input: { id: waiting.id } }],
          'the only cancel this run sent was the queued one, never the settled row’s',
        )
        yield* capture('queue-settled-cancel-refused', refused)

        // The same refusal at a wider terminal: the reason is one line, and the recorded frames are both sizes. The command
        // it names is the whole one: the row already knows this entry's thread, so the person pastes an id, never a
        // placeholder they would have to fill in from another screen.
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => seen.model.width === 120 && seen.text.includes('already landed'), 'the wide refusal')
        assert.include(wide.text, `mao integrations enqueue ${landed.thread}`, 'the refusal names the row’s own thread, so queueing it again is one paste')
        yield* capture('queue-settled-cancel-wide', wide)
        yield* term.resize(80, 24)
        yield* frameMatching(frames, seen => seen.model.width === 80 && onRow(0)(seen), 'the narrow screen again')

        // Closing the screen leaves the keys to the composer, and ctrl+q quits there.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None', 'the closed screen')
        yield* term.press('ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and drives the TUI's real loop: a few seconds here, more when the machine is loaded.
    60_000,
  )

  live(
    'a row that settles between the two presses gets the store’s refusal',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const store = yield* Ref.make<ReadonlyArray<Entry>>(entries)
        const home = yield* scratchHome(config)
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['noted'] }],
          plugins: [queueFixture(calls, store)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, settled, 'the ready connection')

        yield* term.type('/queue')
        yield* frameMatching(frames, seen => seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        yield* frameMatching(frames, inScreen, 'the landing queue')
        yield* term.press('down')
        yield* frameMatching(frames, onRow(1), 'the queued row')
        yield* term.type('t')
        yield* frameMatching(frames, armedOn(waiting.id), 'the cancel confirmation on the queued row')
        assert.deepStrictEqual(cancels(yield* Ref.get(calls)), [], 'the first press on a queued entry cancels nothing')

        // The row settles while the confirmation is open: the screen's rows are the list it loaded, and the store has
        // moved on since. The second press asks anyway, and the operation's own guard is the answer a person gets.
        yield* Ref.set(store, all => all.map(entry => (entry.id === waiting.id ? { ...entry, status: 'landed', settledAt: queuedAt + 1_800_000 } : entry)))
        yield* term.type('t')
        const refused = yield* frameMatching(
          frames,
          seen => seen.model.overlay._tag === 'OpResult' && seen.text.includes('is already landed'),
          'the store’s refusal of the cancel',
        )
        assert.include(
          refused.text,
          `integration ${waiting.id} is already landed`,
          'the answer is the operation’s own: the entry settled, so there was nothing to call off',
        )
        assert.include(refused.text, 'enqueue the thread again', 'and it names the way back into the line')
        assert.strictEqual(cancels(yield* Ref.get(calls)).length, 1, 'the second press sent exactly one cancel, and the store turned it down')

        yield* term.press('ctrl+q')
        yield* Fiber.join(tui)
      }),
    60_000,
  )
})
