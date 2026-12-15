import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect } from 'effect'
import { memoryUsageStore, tracingPlugin, usagePlugin, usageReport } from '../src/index.ts'

const iterations = 100_000
const measure = (label: string, run: Effect.Effect<unknown, unknown>) =>
  Effect.gen(function* () {
    for (let index = 0; index < 5_000; index++) yield* run
    const start = performance.now()
    for (let index = 0; index < iterations; index++) yield* run

    return { label, nsPerCall: Math.round(((performance.now() - start) * 1e6) / iterations) }
  })

const program = Effect.gen(function* () {
  const plain = yield* makeKernel([usagePlugin])
  const traced = yield* makeKernel([tracingPlugin, usagePlugin])
  console.table([
    yield* measure('usage.report without tracing plugin', plain.invoke(usageReport, { groupBy: 'participant' })),
    yield* measure('usage.report with tracing plugin (default tracer)', traced.invoke(usageReport, { groupBy: 'participant' })),
  ])
})
await Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(memoryUsageStore)))
