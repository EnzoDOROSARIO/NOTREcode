import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Effect, Layer, Schema } from 'effect'
import { makeKernel } from '@maocode/kernel'
import { notesPlugin } from './src/contracts.ts'
import { serveGateway } from './src/http-gateway.ts'
import { measureOverhead } from './src/overhead.bench.ts'
import { pyTextPlugin } from './src/python-plugins.ts'
import { platform, runPython } from './test/python.ts'

const calls = Number(process.argv[2] ?? 5000)
const gatewayCalls = Number(process.argv[3] ?? 200)

/** Python client -> HTTP -> kernel -> Python stdio plugin -> back, one fresh TCP connection per call. */
const measureGateway = Effect.scoped(
  Effect.gen(function* () {
    const kernel = yield* makeKernel([notesPlugin, yield* pyTextPlugin()])
    const server = yield* serveGateway(kernel)
    const stdout = yield* runPython({ args: ['client_demo.py', server.url, String(gatewayCalls)] })
    const report = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ latency: Schema.Struct({ calls: Schema.Number, perCallUs: Schema.Number }) })),
    )(stdout)
    return { gatewayCalls: report.latency.calls, gatewayPerCallUs: report.latency.perCallUs }
  }),
)

const program = Effect.gen(function* () {
  return { ...(yield* measureOverhead({ calls })), ...(yield* measureGateway) }
})

console.log(JSON.stringify(await Effect.runPromise(program.pipe(Effect.provide(Layer.merge(platform, NodeHttpServer.layerTest))))))
