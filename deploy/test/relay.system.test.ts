import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { relayCryptoLayer, relayPlugin } from '@notrecode/relay'
import { connect } from '@notrecode/transport/client'
import { pairDevice, PairingLinks, RelaySocket } from '@notrecode/relay/client'
import { devicesPair, relayServe } from '@notrecode/relay/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { unstable_startWorker } from 'wrangler'
import { ensureWorker } from '../src/build-worker.ts'

const owner = { participant: { id: 'owner', kind: 'human' as const }, scope: {}, correlationId: 'workerd-relay' }

describe('Cloudflare relay: RelayRoom Durable Object in workerd', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'an installation and a paired device meet through the Durable Object relay; the device calls threads.list',
      () =>
        Effect.gen(function* () {
          const bundle = yield* ensureWorker({ minify: true })
          const fs = yield* FileSystem.FileSystem
          assert.notMatch(yield* fs.readFileString(bundle.path), /["'](node|cloudflare):/, 'the bundle with the relay room stays node-free')
          const path = yield* Path.Path
          const config = path.join(yield* path.fromFileUrl(new URL('..', import.meta.url)), 'wrangler.jsonc')
          const persist = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-workerd-relay-' })
          const worker = yield* Effect.acquireRelease(
            Effect.promise(async () => {
              const started = await unstable_startWorker({
                config,
                dev: { server: { port: 0 }, inspector: false, persist, logLevel: 'warn', watch: false, enableContainers: false, generateTypes: false },
              })
              await started.ready
              return started
            }),
            started => Effect.promise(() => started.dispose()),
          )
          const relay = (yield* Effect.promise(() => worker.url)).origin.replace(/^http/, 'ws')

          const sqlite = yield* Layer.build(SqlitePlatform.node({ filename: path.join(persist, 'installation.sqlite') }))
          const kernel = yield* makeKernelWithBus([
            threadsPlugin,
            relayPlugin({
              url: relay,
              appUrl: 'https://app.notrecode.test/',
              expandExposure: options => options.expose.flatMap(entry => (entry === '@default' ? ['threads.list'] : [entry])),
            }),
          ]).pipe(Effect.provide(sqlite))
          const connected = yield* Deferred.make<void>()
          yield* kernel.stream(relayServe, {}).pipe(
            Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
            Effect.forkScoped,
          )
          yield* Deferred.await(connected)

          yield* kernel.invoke(threadsCreate, { title: 'Through the edge' }).pipe(withInvocation(owner))
          const link = PairingLinks.parse((yield* kernel.invoke(devicesPair, {})).link)
          const sockets = Layer.mergeAll(Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)
          const credentials = yield* pairDevice({ link: Option.getOrThrow(link), name: 'phone' }).pipe(Effect.provide(sockets))
          const client = yield* connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(
            Effect.provide(RelaySocket.layer(credentials)),
            Effect.provide(sockets),
          )
          const listed = yield* client.invoke(threadsList, {})
          assert.deepStrictEqual(
            listed.threads.map(thread => thread.title),
            ['Through the edge'],
          )
        }).pipe(Effect.scoped),
      // Justified: one workerd boot (and a bundle rebuild when stale), then two handshakes through the Durable Object.
      15_000,
    )
  })
})
