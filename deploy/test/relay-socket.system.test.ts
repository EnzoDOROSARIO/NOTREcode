import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { unstable_startWorker } from 'wrangler'
import { bundleWorker } from '../src/build-worker.ts'

const Probe = Schema.Struct({ status: Schema.Number, frames: Schema.Array(Schema.String) })

describe('Cloudflare profile: the object dials its own rendezvous', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'opens a socket to its own room through the RELAY binding and reads the challenge the room sends first',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-relay-socket-' })
          const entry = yield* path.fromFileUrl(new URL('./fixtures/relay-socket/worker.ts', import.meta.url))
          const bundle = yield* bundleWorker({ entry, file: path.join(directory, 'worker.js'), minify: true })
          const nodeModules = [...new Set(bundle.imports.filter(id => id.startsWith('node:')))].toSorted()
          yield* Effect.logInfo('relay socket bundle', { nodeModules })
          const config = path.join(directory, 'wrangler.json')
          yield* fs.writeFileString(
            config,
            JSON.stringify({
              name: 'relay-socket',
              main: 'worker.js',
              compatibility_date: '2026-11-01',
              no_bundle: true,
              durable_objects: {
                bindings: [
                  { name: 'RELAY', class_name: 'RelayRoom' },
                  { name: 'SOCKET', class_name: 'SocketObject' },
                ],
              },
              migrations: [{ tag: 'v1', new_sqlite_classes: ['RelayRoom', 'SocketObject'] }],
              vars: { NOTRECODE_TOKEN: 'local-test-token' },
            }),
          )

          const probe = yield* Effect.acquireUseRelease(
            Effect.promise(async () => {
              const started = await unstable_startWorker({
                config,
                dev: {
                  server: { port: 0 },
                  inspector: false,
                  persist: path.join(directory, 'state'),
                  logLevel: 'warn',
                  watch: false,
                  enableContainers: false,
                  generateTypes: false,
                },
              })
              await started.ready
              return started
            }),
            started =>
              Effect.promise(async () => {
                const response = await started.fetch('http://notrecode.local/probe')
                const text = await response.text()
                assert.strictEqual(response.status, 200, text)
                return text
              }),
            started => Effect.promise(() => started.dispose()),
          )

          const answer = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Probe))(probe)

          assert.strictEqual(answer.status, 101, 'the room upgraded the socket the object opened')
          assert.lengthOf(answer.frames, 1, 'the room said something first')
          assert.include(answer.frames[0] ?? '', 'Challenge', 'the host side of a handshake starts with the room challenge')
        }),
      // One local workerd boot, two Durable Object classes and the bundle of the room.
      30_000,
    )
  })
})
