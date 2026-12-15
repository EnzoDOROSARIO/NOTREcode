import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { healthList, healthPlugin, memoryUsageStore, usagePlugin } from '../src/index.ts'
import { makeTracingPlugin } from '../src/tracing-entry.ts'
import { asBuilder, chatInvoke, chatPlugin } from './fixtures.ts'

/** A loopback server, read and closed again: every request to this address is refused. */
const deadEndpoint = Effect.gen(function* () {
  const address = yield* Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(NodeHttpServer.layerTest)
      return yield* Effect.gen(function* () {
        yield* HttpServer.serveEffect(Effect.succeed(HttpServerResponse.text('gone')))
        return yield* HttpServer.addressFormattedWith(value => Effect.succeed(value))
      }).pipe(Effect.provideContext(context))
    }),
  )

  return address.startsWith('http') ? address : `http://${address}`
})

/** One SQLite file the two boots share, so a row one wrote is what the next one reads. */
const scratchDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-otlp-health-' }), 'state.db')
})

describe('a dead OTLP collector', () => {
  it.live('is recorded in health.list, which the next boot on the same home still reads', () =>
    Effect.gen(function* () {
      const filename = yield* scratchDatabase
      const endpoint = yield* deadEndpoint

      // The kernel's scope closes inside the database layer, as a runtime's generation closes before its storage does:
      // the final flush runs while health.report can still write.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* makeKernel([
            healthPlugin({}),
            makeTracingPlugin({
              // Six calls with two spans each and a long batch interval: the export loop holds at most one partial
              // batch, so closing the kernel flushes the rest and every failed post goes through health.report.
              otlp: { endpoint, retries: 0, exportIntervalMillis: 60_000, maxBatchSize: 512, shutdownTimeoutMillis: 2_000 },
            }),
            usagePlugin,
            chatPlugin,
          ])
          yield* Effect.forEach(
            Array.from({ length: 6 }, (_, index) => index),
            () => kernel.invoke(chatInvoke, { prompt: 'hi', costMicros: 5 }).pipe(asBuilder),
            { discard: true },
          )
        }),
      ).pipe(Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename }), memoryUsageStore)))

      // The next boot on the same home: the failed final flush is a row, not a log line.
      const listed = yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([healthPlugin({})])
        return yield* kernel.invoke(healthList, {})
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
      const otlp = listed.entries.find(entry => entry.source === 'tracing.otlp')
      assert.isDefined(otlp, 'the next boot reads the export failure the closed one recorded')
      assert.include(otlp?.problem ?? '', 'spans could not be posted to the OpenTelemetry collector')
      assert.include(otlp?.hint ?? '', 'collector')
      assert.include(otlp?.lastError ?? '', 'span(s) dropped')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
