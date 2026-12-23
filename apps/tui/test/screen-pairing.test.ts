import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Participant } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type PairingMethod, type PairingRequest, pairingDecide, pairingMethods, pairingRequests } from '@notrecode/pairing/contracts'
import { threadsWatch } from '@notrecode/threads/contracts'
import { tuiMcpBuiltin } from '@notrecode/tui-mcp/builtin'
import { Effect, Fiber, Ref, Schema, type Scope, Stream } from 'effect'
import * as Terminal from 'effect/Terminal'
import { kernelConnection } from '../src/kernel-connection.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, type Seen } from './harness.ts'
import { callsUntil, frameMatching } from './screen-frames.ts'

/**
 * The Pairing screen: the pairing plugin's own `tui/pairing` module, opened through `/pairing` in the real TUI loop, over
 * a real kernel. A person reads the joiners waiting for them, compares the match code, and allows or denies one — two
 * presses, because the code on both screens is the consent. The offer methods that can mint such a request sit beside
 * the requests, read from `pairing.methods`, so the screen says what this installation can still hand out.
 *
 * The kernel holds what the frame shows and nothing else. A whole runtime here made the first wait last as long as its
 * plugins' modules took to load, past ten seconds on a busy host.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

/** The methods this installation offers: both ask the owner, since the person comparing the code is the consent. */
const methods: ReadonlyArray<PairingMethod> = [
  { id: 'code', label: 'Door code', presents: ['code'], needsOwnerDecision: true },
  { id: 'link', label: 'One-time link', presents: ['link', 'qr'], needsOwnerDecision: true },
]

const request = (change: Pick<PairingRequest, 'id' | 'method' | 'name'> & Partial<PairingRequest>): PairingRequest => ({
  offer: `${change.method}-offer-1`,
  code: 'K7QM-2XFD',
  did: null,
  createdAt: 1_700_000_000_000,
  ...change,
})

/** One joiner reading out a code, one helper that presented its own key and no code: two ways a request arrives. */
const waiting: ReadonlyArray<PairingRequest> = [
  request({ id: 'req-1', method: 'code', name: 'Ada' }),
  request({ id: 'req-2', method: 'link', name: 'helper on box', code: null, did: 'did:key:z6MkExample' }),
]

/** Who sits at the terminal. */
const person: Participant = { id: 'local', kind: 'human' }

/** An installation with no thread yet, so the frame behind the screen is the one a new installation draws. */
const noThreads = definePlugin({
  id: 'no-threads',
  version: '0.1.0',
  operations: [threadsWatch],
  setup: Effect.succeed([
    contribute(threadsWatch).impl({
      name: 'no-threads',
      run: () => Stream.concat(Stream.make({ _tag: 'Snapshot' as const, threads: [], cursor: '0' }), Stream.never),
    }),
  ]),
})

/** The real contracts, with an implementation that answers the samples above and records what the TUI really sent. */
const fixture = (calls: Ref.Ref<ReadonlyArray<Call>>, requests: Ref.Ref<ReadonlyArray<PairingRequest>>) => {
  const record = (operation: string, input: Schema.Json) => Ref.update(calls, all => [...all, { operation, input }])
  return definePlugin({
    id: 'pairing-fixture',
    version: '0.1.0',
    operations: [pairingRequests, pairingMethods, pairingDecide],
    setup: Effect.succeed([
      contribute(pairingRequests).impl({
        name: 'pairing-fixture',
        run: input =>
          Effect.andThen(
            record('pairing.requests', input),
            Effect.map(Ref.get(requests), all => [...all]),
          ),
      }),
      contribute(pairingMethods).impl({
        name: 'pairing-fixture',
        run: input => Effect.andThen(record('pairing.methods', input), Effect.succeed([...methods])),
      }),
      contribute(pairingDecide).impl({
        name: 'pairing-fixture',
        run: input =>
          Effect.gen(function* () {
            yield* record('pairing.decide', input)
            const listed = yield* Ref.get(requests)
            const decided = listed.find(entry => entry.id === input.request)
            if (decided === undefined) return yield* Effect.die(new Error(`no request ${input.request} is waiting`))
            // A decision is final: the request leaves the waiting list, which is what the screen's reload then shows.
            yield* Ref.set(
              requests,
              listed.filter(entry => entry.id !== input.request),
            )

            return { request: decided, decision: input.allow ? ('allowed' as const) : ('refused' as const), deviceId: input.allow ? 'device-1' : null }
          }),
      }),
    ]),
  })
}

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

/** Connected, with the thread list and the terminal's own lease answered: both are in the frame a snapshot holds. */
const settled = (seen: Seen) => seen.model.connection === 'ready' && seen.model.pairing !== null && seen.text.includes('no threads yet')
const screenOpen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'pairing' && settled(seen)
const inScreen = (seen: Seen) => screenOpen(seen) && seen.text.includes('› ● Ada')
/** What `/pairing` answered this build: the screen, or the notice that no slash command goes by that name (the red state). */
const answered = (seen: Seen) => settled(seen) && (inScreen(seen) || seen.text.includes('unknown command /pairing'))

/** A real clock: the TUI loop and its frame waits run on it, so `it.live` is what the frames need. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the pairing screen', () => {
  live(
    'lists the joiners waiting and the methods that can mint one, and allows or denies a picked request after a second press',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const requests = yield* Ref.make<ReadonlyArray<PairingRequest>>(waiting)
        const lease = yield* Effect.promise(() => tuiMcpBuiltin.load({}))
        const kernel = yield* makeKernel([fixture(calls, requests), noThreads, ...lease])
        const connection = kernelConnection({
          kernel,
          participant: person,
          invocation: () => ({ participant: person, scope: {}, correlationId: 'pairing-screen' }),
        })

        const term = yield* makeTestTerminal({ columns: 80, rows: 30 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, settled, 'the ready connection')

        yield* term.type('/pairing')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, answered, 'the pairing screen')
        assert.strictEqual(opened.model.overlay._tag, 'Screen', '`/pairing` opens the screen (`notre pairing requests` is the same read)')
        assert.include(opened.text, 'Pairing · waiting for you · 4', 'the requests come first, with every row counted')
        assert.include(opened.text, '› ● Ada', 'the joiner reading out a code comes first')
        assert.include(opened.text, 'code · match code K7QM-2XFD', 'the code the person compares is on the row')
        assert.include(opened.text, '○ helper on box', 'a joiner with no code is listed too, not hidden')
        assert.include(opened.text, 'link · no code to compare', 'a method with no code says so instead of staying silent')
        assert.include(opened.text, '[a] Allow twice  [d] Deny twice  [esc] close', 'both answers are two presses, and neither is a default')
        // Both reads happened: the requests, and the methods a person can still hand out.
        assert.deepStrictEqual(yield* Ref.get(calls), [
          { operation: 'pairing.requests', input: {} },
          { operation: 'pairing.methods', input: {} },
        ])
        yield* snapshot('pairing', opened)

        // Tab reaches the methods section, which names how each method presents itself and that the owner decides.
        yield* term.press('tab')
        const methodsFrame = yield* frameMatching(frames, seen => screenOpen(seen) && seen.text.includes('Pairing · offer methods · 4'), 'the methods section')
        assert.include(methodsFrame.text, '? Door code')
        assert.include(methodsFrame.text, 'shows code · you decide')
        assert.include(methodsFrame.text, '? One-time link', 'a method whose owner decides is marked on the row')
        assert.include(methodsFrame.text, 'shows link, qr · you decide')
        yield* snapshot('pairing-methods', methodsFrame)

        // Back on the joiners: Enter is not an answer, and neither is the first press of one.
        yield* term.press('tab')
        const loaded = (yield* Ref.get(calls)).length
        yield* term.press('return')
        yield* term.type('a')
        const armed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === 'a',
          'the armed allow',
        )
        assert.include(armed.text, 'press a again to run it · any other key cancels')
        assert.strictEqual((yield* Ref.get(calls)).length, loaded, 'neither enter nor the first press decides anything')
        yield* snapshot('pairing-allow-armed', armed)

        // The second press sends the picked request's own id, its method, and the person's confirm.
        yield* term.type('a')
        const allowed = yield* frameMatching(
          frames,
          seen => screenOpen(seen) && seen.text.includes('Pairing · waiting for you · 3'),
          'the list without the allowed joiner',
        )
        // One write, then the screen's own reload: the two reads a reload makes, in the order the screen declares them.
        assert.deepStrictEqual((yield* Ref.get(calls)).slice(loaded), [
          { operation: 'pairing.decide', input: { request: 'req-1', method: 'code', allow: true, confirm: true } },
          { operation: 'pairing.requests', input: {} },
          { operation: 'pairing.methods', input: {} },
        ])
        assert.notInclude(allowed.text, 'Ada', 'a decided request leaves the waiting list')
        assert.deepStrictEqual((yield* Ref.get(calls)).at(-2), { operation: 'pairing.requests', input: {} }, 'the reload is what dropped it')

        // Deny reads the same way on the joiner left, and sends its own answer.
        const beforeDeny = (yield* Ref.get(calls)).length
        yield* term.type('d')
        yield* frameMatching(
          frames,
          seen => screenOpen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === 'd',
          'the armed deny',
        )
        yield* term.type('d')
        yield* callsUntil(calls, beforeDeny + 1, 'the deny')
        assert.deepStrictEqual((yield* Ref.get(calls))[beforeDeny], {
          operation: 'pairing.decide',
          input: { request: 'req-2', method: 'link', allow: false, confirm: true },
        })
        const denied = yield* frameMatching(
          frames,
          seen => screenOpen(seen) && seen.text.includes('No pairing request is waiting'),
          'the empty waiting section',
        )
        assert.include(denied.text, 'Pairing · waiting for you · 3', 'the empty row plus the two methods left')
        assert.include(denied.text, 'No pairing request is waiting', 'with none left the screen names the one command that makes one')
        assert.include(denied.text, 'notre pairing offer code')
        yield* snapshot('pairing-empty', denied)

        // A method row is not a request: answering it names the row to pick instead of sending a call.
        const beforeMethodRow = (yield* Ref.get(calls)).length
        yield* term.press('tab')
        yield* frameMatching(frames, seen => screenOpen(seen) && seen.text.includes('Pairing · offer methods · 3'), 'the methods of an empty list')
        yield* term.type('aa')
        const wrongRow = yield* frameMatching(frames, seen => screenOpen(seen) && seen.text.includes('this row is a method'), 'the refusal on a method row')
        assert.include(wrongRow.text, 'pick a joiner waiting above, then a or d', 'the row names the one next step instead of a dead end')
        assert.deepStrictEqual((yield* Ref.get(calls)).slice(beforeMethodRow), [], 'no decision left the TUI for a row that is not a request')
        yield* snapshot('pairing-method-row', wrongRow)

        // The channel that decides a request is the person's: the kernel flags `pairing.decide` as an approval, which is
        // what the terminal's paired-agent channel refuses by (`plugins/tui-mcp/src/policy.ts`), so the screen never
        // offers a path around it: every action it declares carries `confirm: true` with no default answer.
        assert.strictEqual(pairingDecide.approval, true, 'a pairing decision stays a person’s, so no agent channel may run it')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Longer than one frame wait, so a wait that fails dies with the frame it was left on.
    20_000,
  )
})
