import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runKind, runsList, runsPlugin, runsStart } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { connect, type TransportClient } from '@notrecode/transport/client'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { relayCryptoLayer } from '../src/channel.ts'
import { type DeviceCredentials, pairDevice, RelaySocket } from '../src/client.ts'
import { deviceExposure } from '../src/device-exposure.ts'
import { devicesPair, relayServe } from '../src/contracts.ts'
import { PairingLinks } from '../src/link.ts'
import { serveRelay } from '../src/node.ts'
import { relayPlugin } from '../src/plugin.ts'

/**
 * The hole: `runs.start` is in `@default`, so a paired phone holds it, and it starts any registered kind. `agent.turn`
 * runs the agent on the owner's model accounts, so a device the owner never granted `@ui` could spend them by sending
 * `runs.start { kind: "agent.turn" }`. The fix: a kind declares its start operation, and `runs.start` refuses a caller
 * whose grant does not include it. This test drives the real relay path (pairing → encrypted transport → kernel).
 */

const gatedKind = 'test.gated-turn'

/** A stand-in for `agent.turn`: registers the start operation it needs, then does nothing expensive. */
const gatedKindPlugin = definePlugin({
  id: 'test-gated-kind',
  version: '0.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: gatedKind,
      description: 'Stands in for agent.turn: only a caller granted agent.run may start it.',
      input: Schema.Struct({}),
      output: Schema.Struct({ ok: Schema.Boolean }),
      startOperation: 'agent.run',
      run: () => Effect.succeed({ ok: true }),
    }),
  ]),
})

/** `@default` is the runtime's real client set; `agent.run` is what `@ui` adds, and what starting a turn needs. */
const expandExposure = (options: { readonly expose: ReadonlyArray<string> }) =>
  options.expose.flatMap(entry =>
    entry === '@default'
      ? ['runs.start', 'runs.get', 'runs.list', 'devices.self', 'threads.list']
      : entry === '@ui'
        ? ['agent.run', 'agent.steer', 'agent.events']
        : [entry],
  )

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(environment))

const installation = Effect.gen(function* () {
  const relay = yield* serveRelay()
  const kernel = yield* makeKernel([
    gatedKindPlugin,
    runsPlugin(),
    relayPlugin({ url: relay.wsUrl, appUrl: 'https://app.notrecode.test/', expandExposure, revocationCheckSeconds: 1 }),
  ])
  const connected = yield* Deferred.make<void>()
  yield* kernel.stream(relayServe, {}).pipe(
    Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
    Effect.forkScoped,
  )
  yield* Deferred.await(connected)

  const pair = (grants: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const pairing = yield* kernel.invoke(devicesPair, { expose: grants })

      const link = PairingLinks.parse(pairing.link)
      if (Option.isNone(link)) throw new Error(`unparseable pairing link ${pairing.link}`)
      return link.value
    })
  return { kernel, pair }
})

const clientOf = (credentials: DeviceCredentials) =>
  connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials)))

const start = (client: TransportClient, runId: string) => client.invoke(runsStart, { kind: gatedKind, input: {}, runId })

describe('a paired device starting a run kind it was not granted', () => {
  it.live(
    'a `@default` device is refused and told how to grant it, while the owner and a `@ui` device can start it',
    () =>
      provided(
        Effect.gen(function* () {
          const { kernel, pair } = yield* installation
          const plain = yield* clientOf(yield* pairDevice({ link: yield* pair(['@default']), name: 'phone' }))
          const refused = yield* Effect.flip(start(plain, 'device-default'))
          assert.strictEqual(refused._tag, 'OperationDenied')
          if (refused._tag !== 'OperationDenied') return
          assert.include(refused.reason, gatedKind)
          assert.include(refused.reason, 'agent.run', 'names the operation the kind needs')
          assert.include(refused.reason, 'notre pair --expose agent.run', 'names how to grant it to a device')
          // Refused at admit: the device wrote no run row, and nothing was started on the owner's accounts.
          assert.deepStrictEqual(yield* plain.invoke(runsList, {}), [])

          // The owner at the keyboard is unrestricted.
          const owner = yield* kernel.invoke(runsStart, { kind: gatedKind, input: {}, runId: 'owner-run' })
          assert.strictEqual(owner.state, 'completed')

          // The owner grants `@ui` (`agent.run`): the same call now starts the kind.
          const ui = yield* clientOf(yield* pairDevice({ link: yield* pair(['@default', '@ui']), name: 'trusted phone' }))
          const started = yield* start(ui, 'device-ui')
          assert.strictEqual(started.state, 'completed')
        }),
      ),
    15_000,
  )

  it.effect('@tools resolves to the current tool set for a device that asked for it, never silently to nothing', () =>
    Effect.sync(() => {
      const tools = new Set(['threads.list', 'shell.run'])
      const expand = (entries: ReadonlyArray<string>) => entries.flatMap(entry => (entry === '@default' ? ['runs.start', 'runs.get'] : [entry]))
      assert.deepStrictEqual(
        [...deviceExposure({ entries: ['@default', '@tools'], expand, tools, admin: new Set() })],
        ['runs.start', 'runs.get', 'threads.list', 'shell.run'],
      )
      // A generation that offers no tools leaves none: the device is refused those calls, not waved through.
      assert.deepStrictEqual([...deviceExposure({ entries: ['@tools'], expand, tools: new Set(), admin: new Set() })], [])
    }),
  )
})
