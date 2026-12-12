import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, expect, it } from '@effect/vitest'
import { runWorker } from '@notrecode/fleet'
import { localConnection } from '@notrecode/sdk'
import { Deferred, Effect, Fiber, FileSystem, Layer, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'
import { hostedTestFleetPlugin } from '@notrecode/fleet/testing'

/**
 * The Fleet screen (channel-parity rank 8, the TUI half): a read-only list of the workers this installation's coordinator
 * holds a lease for. `/fleet` opens it over the plugin's own `tui/fleet` module, and each row is one enrolled worker with
 * its machine, its slots and its lease state. Nothing is mocked and nothing is enrolled from here: a real coordinator
 * answers `fleet.workers` and a real worker dials out over a loopback WebSocket, exactly as `plugins/fleet/test` does.
 */

/**
 * The platform is the machine's: the snapshots keep the row's shape on every host. Its name has a different length on
 * each (linux, darwin), so the padding that follows it up to the frame is collapsed too.
 */
const clean = (text: string) => text.replace(new RegExp(`${process.platform}(.*?) +│`, 'gu'), '<platform>$1 │')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const served = (seen: Seen) => (seen.model.tools ?? []).some(tool => tool.operation === 'fleet.workers')
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'fleet' && seen.model.overlay.rows.length >= 1 && settled(seen)

/** Everything the coordinator's listener and a worker need, provided once as an entry point would. */
const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom, NodeSocket.layerWebSocketConstructor)

const live = (name: string, test: () => Effect.Effect<void, unknown, Scope.Scope | Layer.Success<typeof platform>>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(platform), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

describe('the fleet screen', () => {
  live(
    'lists the worker the coordinator leased, with its platform, its slots and its lease, and offers no way to enroll or run',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          platform,
          // What `notre serve` hosts when `fleet.enabled` is on: the coordinator listens on a free loopback port.
          plugins: [hostedTestFleetPlugin({})],
        })
        yield* Effect.addFinalizer(() => connection.close)

        // The token a person would run `notre worker join` with: the same operation, on the same coordinator.
        // SAFETY: `fleet.enroll` answers `{ url, token, expiresInMs }`; this test reads the two a worker dials with.
        const enrollment = (yield* connection.invokeEncoded('fleet.enroll', {})) as { readonly url: string; readonly token: string }
        const fs = yield* FileSystem.FileSystem
        const workerHome = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-tui-worker-' })
        const joined = yield* Deferred.make<void>()
        yield* Effect.forkScoped(
          Effect.scoped(
            runWorker({
              url: enrollment.url,
              token: enrollment.token,
              workerId: 'worker-1',
              homeDirectory: workerHome,
              slots: 1,
              tools: ['node'],
              onJoined: Deferred.succeed(joined, undefined),
            }),
          ),
        )
        yield* Deferred.await(joined)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* term.type('/fleet')
        // The slash list asks for the exposed operations on its first key: wait until `tools.list` names `fleet.workers`,
        // which is what offers the screen, then press.
        yield* frameMatching(frames, seen => settled(seen) && served(seen), 'the tools list naming fleet.workers')
        yield* frameMatching(frames, seen => seen.text.includes('/fleet') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')

        const shown = yield* frameMatching(frames, inScreen, 'the fleet rows')
        assert.include(shown.text, 'Fleet · workers · 1', 'one section, one leased worker')
        assert.include(shown.text, 'worker-1', 'the row is the worker the coordinator holds')
        assert.include(shown.text, process.platform, 'the row names the worker machine')
        assert.include(shown.text, '1 slot', 'the row names how much work it takes')
        assert.include(shown.text, 'idle', 'the row names its lease: nothing in flight')
        // Read-only: the screen offers no enroll and no run, so the terminal never takes a worker.
        assert.notInclude(shown.text, '[e] ', 'no key enrolls a worker')
        assert.notInclude(shown.text, 'fleet.enroll', 'the screen never calls the enrolling operation')
        yield* snapshot('fleet', shown)

        // The same row at a wider terminal: both sizes are the recorded evidence.
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* snapshot('fleet-wide', wide)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    60_000,
  )
})
