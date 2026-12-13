/* oxlint-disable antislop/require-safety-comment-for-type-assertion, antislop/no-unknown-parameters, antislop/no-unknown-returns, antislop/no-unsafe-dictionary-type, antislop/no-known-value-widening, antislop/no-runtime-typeof -- verification/bench/ is evidence, not product code: these files intentionally type from the untyped shape each compiler actually receives (a decoded JSON value, a Zod mirror declared structurally, a workload harness), which is exactly what the rules police in shipped boundaries. */
/**
 * The Zod reference, measured exactly the way `worker.ts` measures Effect Schema:
 *
 *   node --expose-gc verification/bench/schema-compilers/zod-worker.ts --variant <runtime|global|selective>
 *
 * Same process shape (dynamic, ordered imports; one variant per process), same `measure` loop from `measure.ts`, same
 * valid/invalid payloads. What differs is unavoidable and is what the row means: Zod returns a parsed copy and reports
 * failures through `ZodError` with an `issues` array, so a "refusal" here is a thrown `ZodError`, not a `SchemaError`.
 *
 * If `apps/cli` drops its `zod` dependency the worker exits 0 with `SKIP` on its last line, and `run.ts` records the rows
 * as unavailable instead of failing the whole run.
 */
import { gc, measure, memory, outcome, type Rates } from './measure.ts'

const variantOf = (argv: ReadonlyArray<string>): 'runtime' | 'global' | 'selective' => {
  const index = argv.indexOf('--variant')
  const value = index === -1 ? '' : argv[index + 1]
  if (value === 'runtime' || value === 'global' || value === 'selective') return value
  throw new Error(`--variant must be runtime, global or selective (got ${JSON.stringify(value)})`)
}

const main = async () => {
  const variant = variantOf(process.argv)
  const timings: Record<string, number> = {}
  const clock = (label: string, started: number) => {
    timings[label] = Math.round((performance.now() - started) * 1000) / 1000
  }

  let started = performance.now()
  const reference = await import('./zod-reference.ts')
  const { z, version } = await reference.loadZod(variant)
  clock('import.zod', started)

  gc()
  const heapAfterLoad = memory()

  started = performance.now()
  const built = reference.zodWorkloads(z, variant)
  clock('setup', started)

  gc()
  const heapAfterSetup = memory()

  started = performance.now()
  const bound = built.map(workload => ({
    name: workload.name,
    run: (input: unknown) => workload.schema.parse(input),
    valid: workload.valid,
    invalid: workload.invalid,
  }))
  clock('bind', started)

  const cold: Record<string, number> = {}
  for (const workload of bound) {
    const first = performance.now()
    workload.run(workload.valid)
    cold[workload.name] = Math.round((performance.now() - first) * 1000) / 1000
  }
  const correctness: Record<string, unknown> = {}
  for (const workload of bound) {
    correctness[workload.name] = { valid: outcome(workload.run, workload.valid), invalid: outcome(workload.run, workload.invalid) }
  }

  const valid: Record<string, Rates> = {}
  const invalid: Record<string, Rates> = {}
  const allocations: Record<string, number> = {}
  for (const workload of bound) {
    valid[workload.name] = measure(() => workload.run(workload.valid), { warmupMs: 120, measureMs: 400, maxSamples: 1_000_000 })
    invalid[workload.name] = measure(
      () => {
        try {
          workload.run(workload.invalid)
        } catch {
          // Building the issue list is what the failure path costs.
        }
      },
      { warmupMs: 40, measureMs: 200, maxSamples: 400_000 },
    )
    // Time-boxed, so a 200 µs workload does not spend four seconds here: the same 20 000 ops when the workload is fast,
    // and whatever fits in 60 ms when it is not.
    gc()
    const before = process.memoryUsage().heapUsed
    let count = 0
    const allocDeadline = performance.now() + 60
    while (count < 20_000) {
      workload.run(workload.valid)
      count++
      if ((count & 63) === 0 && performance.now() > allocDeadline) break
    }
    allocations[workload.name] = Math.round(((process.memoryUsage().heapUsed - before) / count) * 10) / 10
  }

  const beforeFirstValue = ['import.zod', 'setup', 'bind'].reduce((sum, key) => sum + (timings[key] ?? 0), 0)

  console.log(
    `RESULT ${JSON.stringify({
      variant: `zod-${variant}`,
      node: process.version,
      zod: version,
      coldStart: { ...timings, firstDecode: cold, beforeFirstValue: Math.round(beforeFirstValue * 1000) / 1000 },
      memory: { heapAfterLoad, heapAfterSetup, final: memory(), retainedSetup: heapAfterSetup.heap - heapAfterLoad.heap },
      allocations,
      valid,
      invalid,
      correctness,
    })}`,
  )
}

await main().catch(error => {
  console.log(`SKIP zod reference unavailable: ${String((error as Error)?.message ?? error).slice(0, 200)}`)
})
