import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Layer, Ref } from 'effect'
import { FetchHttpClient, HttpServer, HttpServerResponse } from 'effect/http'
import { watchtowerDiff, watchtowerReport, watchtowerScan } from '../src/contracts.ts'
import { watchtowerPlugin } from '../src/index.ts'
import { database } from './harness.ts'

it.live('keeps docs evidence offline or on HTTP error, and drops it when the page actually changes', () =>
  Effect.scoped(
    Effect.gen(function* () {
      const page = yield* Ref.make(HttpServerResponse.text('# MCP servers'))
      const server = yield* Layer.build(NodeHttpServer.layerTest)
      const url = yield* Effect.gen(function* () {
        yield* HttpServer.serveEffect(Ref.get(page))
        return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
      }).pipe(Effect.provideContext(server))
      const kernel = yield* makeKernel([watchtowerPlugin({ sources: [{ id: 'docs', name: 'Docs', docsUrls: [url] }] })])
      const first = yield* kernel.invoke(watchtowerScan, {})
      assert.strictEqual(first.sources[0]?.signalCount, 1)
      const report = yield* kernel.invoke(watchtowerReport, {})

      const offline = yield* kernel.invoke(watchtowerScan, { offline: true })
      assert.strictEqual(offline.sources[0]?.signalCount, 1)
      assert.deepStrictEqual(offline.sources[0]?.featuresRemoved, [])

      yield* Ref.set(page, HttpServerResponse.text('# Browser automation', { status: 503 }))
      const unavailable = yield* kernel.invoke(watchtowerScan, {})
      assert.strictEqual(unavailable.sources[0]?.signalCount, 1)
      assert.deepStrictEqual(unavailable.sources[0]?.featuresRemoved, [])
      assert.deepStrictEqual(unavailable.sources[0]?.featuresAdded, [])
      assert.match(unavailable.sources[0]?.warnings[0] ?? '', /HTTP 503/)
      const unchanged = yield* kernel.invoke(watchtowerDiff, {})
      assert.strictEqual(unchanged.sinceReportId, report.reportId)
      assert.deepStrictEqual(unchanged.statusChanges, [])

      yield* Ref.set(page, HttpServerResponse.text('# Usage'))
      const changed = yield* kernel.invoke(watchtowerScan, {})
      assert.deepStrictEqual(changed.sources[0]?.featuresRemoved, ['mcp-client'])
    }).pipe(Effect.provide(database), Effect.provide(FetchHttpClient.layer), Effect.provide(NodeServices.layer)),
  ),
)
