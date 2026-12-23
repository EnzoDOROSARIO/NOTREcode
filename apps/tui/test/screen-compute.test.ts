import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { computeGet, computeList, computeProviders, type Machine, operations, type ProviderInfo } from '@notrecode/compute/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Effect, Fiber, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Compute screen (`plans/work/ui-parity.md` rank 8, the TUI half): read-only, because provisioning and releasing
 * spend money or machine time and stay on the CLI. `/compute` lists the provisioned machines from `compute.list` and the
 * providers `compute.providers` offers, Tab moves between the two sections and `d` reads one machine with `compute.get`.
 * The frames come from the real TUI loop over a local connection, so every key press is one kernel call the real
 * contracts validated.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

const machine = (change: Pick<Machine, 'id' | 'provider' | 'state'> & Partial<Machine>): Machine => ({
  spec: {},
  workerId: change.id,
  runId: `compute-provision-${change.id}`,
  reason: null,
  createdAt: 1_700_000_000_000,
  readyAt: 1_700_000_060_000,
  releasedAt: null,
  lastUsedAt: null,
  idleTtlMs: 900_000,
  costMicrosPerHour: 1_000_000,
  costMicros: 250_000,
  ...change,
})

/** One ready machine and one that failed, so the screen shows a state and a reason beside it. */
const machines: ReadonlyArray<Machine> = [
  machine({ id: 'box-one', provider: 'local', state: 'ready', spec: { cpu: 2, labels: ['gpu'] } }),
  machine({ id: 'box-two', provider: 'ssh', state: 'failed', reason: 'ssh: connection refused', costMicros: 0, workerId: null }),
]

const providers: ReadonlyArray<ProviderInfo> = [
  {
    provider: 'local',
    description: 'A directory on this machine that runs the worker as a process.',
    configured: true,
    hint: null,
    costMicrosPerHour: 0,
    supports: ['cpu', 'labels'],
  },
  {
    provider: 'ssh',
    description: 'A host this installation reaches over ssh.',
    configured: false,
    hint: 'Add a host with `notre compute hosts add <name> <user@host>`, then read `notre compute providers` again.',
    costMicrosPerHour: 0,
    supports: ['cpu', 'memoryMb', 'region'],
  },
]

/** `compute.get` takes a machine id; the fixture reads it the way the screen sends it. */
const machineIdOf = (input: Schema.Json) => ScreenSpecs.decode(Schema.Struct({ machineId: Schema.String }), input).machineId

/** The real contracts, with an implementation that answers the samples above and records what the TUI really sent. */
const fixture = (calls: Ref.Ref<ReadonlyArray<Call>>) => {
  const record = (operation: string) => (input: Schema.Json) => Ref.update(calls, all => [...all, { operation, input }])
  const answer = <A extends Schema.Json>(operation: string, input: Schema.Json, output: A) => Effect.andThen(record(operation)(input), Effect.succeed(output))
  return definePlugin({
    id: 'compute-fixture',
    version: '0.1.0',
    operations,
    setup: Effect.succeed([
      contribute(computeList).impl({ name: 'compute-fixture', run: input => answer('compute.list', input, [...machines]) }),
      contribute(computeProviders).impl({ name: 'compute-fixture', run: input => answer('compute.providers', input, [...providers]) }),
      contribute(computeGet).impl({
        name: 'compute-fixture',
        run: input =>
          answer(
            'compute.get',
            input,
            machines.find(entry => entry.id === machineIdOf(input)) ?? machine({ id: 'missing', provider: 'local', state: 'failed' }),
          ),
      }),
    ]),
  })
}

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

/** No thread is open here, so the frame is settled once the runtime answered: nothing else fills the status line. */
const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'compute' && seen.model.overlay.rows.length >= 3 && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the compute screen', () => {
  live(
    'lists the machines and the providers, moves between the two sections, and reads one machine',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = yield* bootedConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [fixture(calls)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready', 'the ready connection')

        yield* term.type('/compute')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen, 'the machine and provider rows')
        assert.include(opened.text, 'Compute · machines · 4', 'the title names the section Tab is in and the row count')
        assert.strictEqual(opened.model.overlay._tag === 'Screen' ? opened.model.overlay.index : -1, 0, 'the newest machine is selected')
        assert.include(opened.text, '● box-one · local')
        assert.include(opened.text, 'ready · worker box-one · $1.00/h')
        assert.include(opened.text, '✗ box-two · ssh')
        assert.include(opened.text, 'failed · ssh: connection refused', 'a failed machine says why')
        assert.include(opened.text, '[d] Detail  [esc] close')
        assert.deepStrictEqual(yield* Ref.get(calls), [
          { operation: 'compute.list', input: {} },
          { operation: 'compute.providers', input: {} },
        ])
        yield* snapshot('compute', opened)

        // `d` reads the selected machine: `compute.get` is the only thing the TUI asks for, read-only.
        yield* term.type('d')
        const detail = yield* frameMatching(frames, seen => shows(seen, 'compute.get'), 'the machine detail')
        assert.include(detail.text, 'box-one · local · ready')
        assert.include(detail.text, 'worker box-one · run compute-provision-box-one')
        assert.deepStrictEqual((yield* Ref.get(calls)).at(-1), { operation: 'compute.get', input: { machineId: 'box-one' } })
        yield* snapshot('compute-detail', detail)

        // Esc goes back to the screen; Tab moves to the providers, which no key acts on: they are read, not provisioned.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.press('tab')
        const other = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.section === 1,
          'the providers',
        )
        assert.include(other.text, 'Compute · providers · 4')
        assert.include(other.text, '● local · ready')
        assert.include(other.text, 'free · honours cpu, labels')
        assert.include(other.text, '! ssh · not configured')
        assert.include(other.text, 'Add a host with `notre compute hosts', 'an unconfigured provider names its fix')
        yield* snapshot('compute-providers', other)

        // `d` on a provider says what it takes, instead of asking `compute.get` for a machine that is not there.
        yield* term.type('d')
        const refused = yield* frameMatching(
          frames,
          seen => seen.model.overlay._tag === 'Screen' && seen.text.includes('a provider has no machine to read'),
          'the refusal',
        )
        assert.notInclude(refused.text, 'compute.get')
        assert.strictEqual((yield* Ref.get(calls)).filter(call => call.operation === 'compute.get').length, 1)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop: about 2 s here, more when the machine is loaded.
    30_000,
  )
})
