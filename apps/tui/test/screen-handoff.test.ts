import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { type Connection } from '@notrecode/sdk'
import { Effect, Fiber, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Handoff screen (VISION 3.16, the TUI half): the handoffs of the open thread, the owner they left it with, and the
 * agents it can go to next. `/handoff` reads `handoff.list` with `agents.list` beside it; `b` previews the brief the
 * target would get (`handoff.brief`), `h` arms a handoff and the same key runs it (`threads.handoff`, a summarize brief
 * into a fresh thread) and Enter opens the thread a handoff row names. Nothing is mocked: the real handoff plugin answers
 * every call, and every call the screen sends is recorded, so the test reads what it asked the kernel for.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

/** Thread ids and handoff stamps are minted per run: the snapshots keep the frame's shape, both folded. */
const clean = (text: string) =>
  text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/gu, '<at>')
    // The sidebar's thread count catches up with the handoff's new thread on its own watch, so it is not this frame's.
    .replace(/─ threads \d+ /gu, '─ threads <n> ')
    .replace(/●/gu, ' ')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

/** The real connection, with every call it carries kept: what the screen sent is what the test reads, not a mock. */
const recorded = (inner: Connection, calls: Ref.Ref<ReadonlyArray<Call>>): Connection => ({
  ...inner,
  invokeEncoded: (operation, input) =>
    Effect.andThen(
      Ref.update(calls, all => [...all, { operation, input }]),
      inner.invokeEncoded(operation, input),
    ),
})

/** The calls the screen made to one operation, in the order it made them. */
const callsOf = (calls: Ref.Ref<ReadonlyArray<Call>>, operation: string) =>
  Effect.map(Ref.get(calls), all => all.filter(call => call.operation === operation).map(call => call.input))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'handoff' && settled(seen)

const rowsOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rows : [])
const keysOf = (seen: Seen) => rowsOf(seen).map(row => row.key)
const selectedOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' ? seen.model.overlay.rowKey : null)
const handoffRows = (seen: Seen) => keysOf(seen).filter(key => key.startsWith('handoff:')).length

const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && settled(seen) && seen.text.includes(text)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

const question = 'the handoff brief drops the last line of every tool result'

describe('the handoff screen', () => {
  live(
    'lists the thread’s handoffs and agents, refuses an empty list, previews the brief, hands off on a second press and opens the new thread',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const home = yield* scratchHome(config)
        const inner = yield* bootedConnection({ home, project: null, capabilities: ['models', 'agent-loop'], scripted: [{ text: ['noted'] }] })
        yield* Effect.addFinalizer(() => inner.close)
        const connection = recorded(inner, calls)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        // A thread is created by its first message, as a person starts one from the composer.
        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')
        yield* term.type(question)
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

        // `/handoff` on a thread nothing was handed off from yet: one row says so and names the command that fills it,
        // and the agents below are already the targets the screen offers.
        yield* term.type('/handoff')
        yield* frameMatching(frames, seen => seen.text.includes('/handoff') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const empty = yield* frameMatching(frames, seen => inScreen(seen) && keysOf(seen).length >= 2, 'the handoff screen')
        assert.include(empty.text, 'Handoff · this thread ·', 'the first section is this thread’s own handoffs')
        assert.strictEqual(keysOf(empty)[0], 'handoff:none', 'nothing was handed off yet: the row says so before the agents')
        assert.include(empty.text, 'notre threads handoff', 'the empty row names the command that makes the first handoff')
        assert.include(keysOf(empty), 'agent:default', 'the agents are the targets the screen offers')
        assert.include(empty.text, '[b] Preview the brief', 'the brief is one key away')
        assert.include(empty.text, '[h] Hand off twice', 'the handoff asks for a second press')
        yield* snapshot('handoff-empty', empty)

        // `h` on that row takes no target, and says what to do instead of leaving the frame identical, on the first press
        // and without asking to confirm ("refuse a screen action before it asks to confirm", 990f3f286).
        yield* term.type('h')
        const refused = yield* frameMatching(frames, seen => seen.text.includes('! this thread has no handoff yet'), 'the refusal')
        assert.isNull(refused.model.overlay._tag === 'Screen' ? refused.model.overlay.confirming : null, 'a refused handoff never arms')
        assert.include(refused.text, 'h on an agent below', 'the refusal names the key that does have a target')

        // One summarize handoff into a fresh thread, made through the same operation the screen calls: the screen lists
        // what happened, and `h` on that row hands the thread off again to the same agent.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        // SAFETY: `threads.handoff` answers `{ handoff: { threadId } }`; this test reads the new thread's id.
        const seeded = (yield* connection.invokeEncoded('threads.handoff', {
          threadId,
          to: { agent: 'default' },
          mode: 'summarize',
          run: false,
        })) as { readonly handoff: { readonly threadId: string } }
        const seededThread = seeded.handoff.threadId
        assert.notStrictEqual(seededThread, threadId, 'a summarize handoff opens a new thread')
        const before = (yield* callsOf(calls, 'threads.handoff')).length

        yield* term.type('/handoff')
        yield* frameMatching(frames, seen => seen.text.includes('/handoff') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const opened = yield* frameMatching(
          frames,
          seen => inScreen(seen) && keysOf(seen)[0]?.startsWith('handoff:') === true && keysOf(seen)[0] !== 'handoff:none',
          'the listed handoff',
        )
        assert.include(opened.text, '⇢ summarize → default', 'the row names what the handoff did and who took over')
        assert.include(opened.text, '⏎ opens it', 'the row says how to reach the thread it names')
        yield* snapshot('handoff', opened)

        // `b` previews what the next context gets: the same brief `threads.handoff` would post, trimmed to its budget.
        yield* term.type('b')
        const preview = yield* frameMatching(frames, seen => shows(seen, 'Handed off by'), 'the brief preview')
        assert.include(preview.text, 'left in the source', 'the preview says what the brief leaves in the source thread')
        assert.include(preview.text, 'to default', 'the preview names the runtime the thread would go to')
        assert.deepStrictEqual(
          (yield* callsOf(calls, 'handoff.brief')).at(-1),
          { threadId, to: { agent: 'default' } },
          'the preview read the brief of the open thread, for the target the row names',
        )
        yield* snapshot('handoff-preview', preview)

        // The wide frame at the same point: both sizes are the recorded evidence.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the preview')
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* snapshot('handoff-wide', wide)
        yield* term.resize(80, 24)
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 80, 'the narrow frame again')

        // `h` asks first: the first press only arms it, and nothing reaches the kernel.
        yield* term.type('h')
        const armed = yield* frameMatching(frames, seen => seen.text.includes('any key cancels'), 'the handoff confirmation')
        assert.include(armed.text, 'press h again to run it')
        assert.deepStrictEqual((yield* callsOf(calls, 'threads.handoff')).length, before, 'the first press sent no handoff')
        yield* snapshot('handoff-armed', armed)

        // The second `h` hands the thread off once: a summarize brief into a fresh thread, and no run started for the
        // person (a handoff to a runtime that is not the default spends that account's subscription).
        yield* term.type('h')
        const handed = yield* frameMatching(frames, seen => shows(seen, 'summarize handoff'), 'the handoff result')
        assert.deepStrictEqual(
          (yield* callsOf(calls, 'threads.handoff')).slice(before),
          [{ threadId, to: { agent: 'default' }, mode: 'summarize', run: false }],
          'one handoff, to the target the row names',
        )
        assert.include(handed.text, '⏎ on the new row opens it', 'the result says how to reach the new thread')
        yield* snapshot('handoff-handed', handed)

        // The new handoff is a row of the screen behind the result, and Enter on it opens the thread the brief started:
        // a handoff row names the thread its brief went to, the same `{ thread }` the TUI's `tui.thread.select` takes.
        yield* term.press('escape')
        const reloaded = yield* frameMatching(frames, seen => inScreen(seen) && handoffRows(seen) === 2, 'the reloaded screen')
        const rows = rowsOf(reloaded)
        const newest = rows.find(row => row.key.startsWith('handoff:') && opensOf(row) !== threadId && opensOf(row) !== seededThread)
        assert.isDefined(newest, 'the handoff the screen made is a row that opens its own thread')
        const opensTo = newest === undefined ? '' : opensOf(newest)
        const index = rows.findIndex(row => row.key === newest?.key)
        for (let step = 0; step < index; step++) yield* term.press('down')
        const onNewest = yield* frameMatching(frames, seen => inScreen(seen) && selectedOf(seen) === newest?.key, 'the new handoff row')
        assert.include(onNewest.text, '⏎ opens it')
        yield* term.press('return')
        const openedThread = yield* frameMatching(
          frames,
          seen =>
            seen.model.overlay._tag === 'None' && settled(seen) && seen.model.selected === opensTo && seen.text.includes('Continue the work described above'),
          'the thread the new handoff names, with the brief it started from',
        )
        assert.notStrictEqual(openedThread.model.selected, threadId, 'Enter opened the new thread, not the source')
        assert.notStrictEqual(openedThread.model.selected, seededThread, 'nor the handoff the test seeded')
        assert.include(openedThread.text, '## Your task', 'the new thread started from the brief, whose last section says what to do')

        yield* term.press('ctrl+q')
        yield* Fiber.join(tui)
      }),
    60_000,
  )
})

/** The thread a row's Enter opens, as its own data carries it (`open` reads it and nothing else does). */
const opensOf = (row: ReturnType<typeof rowsOf>[number]): string => {
  const data = row.data
  return typeof data === 'object' && data !== null && 'opens' in data && typeof data.opens === 'string' ? data.opens : ''
}
