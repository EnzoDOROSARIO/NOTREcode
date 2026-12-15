import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeStdio from '@effect/platform-node/NodeStdio'
import { Console, Effect, Layer, Schema, Stdio } from 'effect'
import { makeKernel } from '@notrecode/kernel/kernel'
import { notesPlugin } from './src/contracts.ts'
import { serveGateway } from './src/http-gateway.ts'
import { measureOverhead } from './src/overhead.bench.ts'
import { pyTextPlugin } from './src/python-plugins.ts'
import { platform, runPython } from './test/python.ts'

/** Python client -> HTTP -> kernel -> Python stdio plugin -> back, one fresh TCP connection per call. */
const measureGateway = (gatewayCalls: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const kernel = yield* makeKernel([notesPlugin, pyTextPlugin()])
      const server = yield* serveGateway(kernel)
      const stdout = yield* runPython({ args: ['client_demo.py', server.url, String(gatewayCalls)] })

      const report = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ latency: Schema.Struct({ calls: Schema.Number, perCallUs: Schema.Number }) })),
      )(stdout)
      return { gatewayCalls: report.latency.calls, gatewayPerCallUs: report.latency.perCallUs }
    }),
  )

const program = Effect.gen(function* () {
  const argv = yield* (yield* Stdio.Stdio).args
  const calls = Number(argv[0] ?? 5000)
  yield* Console.log(JSON.stringify({ ...(yield* measureOverhead({ calls })), ...(yield* measureGateway(Number(argv[1] ?? 200))) }))
})

program.pipe(Effect.provide(Layer.mergeAll(platform, NodeHttpServer.layerTest, NodeStdio.layer)), NodeRuntime.runMain)
