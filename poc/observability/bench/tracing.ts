import { makeKernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { modelsPlugin, usageReport } from '../src/models.ts'
import { tracingPlugin } from '../src/tracing.ts'

const iterations = 100_000
const measure = (label: string, run: Effect.Effect<unknown, unknown>) =>
  Effect.gen(function* () {
    for (let index = 0; index < 5_000; index++) yield* run
    const start = performance.now()
    for (let index = 0; index < iterations; index++) yield* run
    return { label, nsPerCall: Math.round(((performance.now() - start) * 1e6) / iterations) }
  })

const program = Effect.gen(function* () {
  const options = { unavailable: new Set<string>(), budgetMicros: 1 }
  const plain = yield* makeKernel([modelsPlugin(options)])
  const traced = yield* makeKernel([tracingPlugin, modelsPlugin(options)])
  console.table([
    yield* measure('usage.report without tracing plugin', plain.invoke(usageReport, { participant: 'me' })),
    yield* measure('usage.report with tracing plugin (default tracer)', traced.invoke(usageReport, { participant: 'me' })),
  ])
})
await Effect.runPromise(Effect.scoped(program))
