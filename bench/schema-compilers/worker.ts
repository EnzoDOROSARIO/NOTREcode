/* oxlint-disable antislop/require-safety-comment-for-type-assertion, antislop/no-unknown-parameters, antislop/no-unknown-returns, antislop/no-unsafe-dictionary-type, antislop/no-known-value-widening, antislop/no-runtime-typeof -- bench/ is evidence, not product code: these files intentionally type from the untyped shape each compiler actually receives (a decoded JSON value, a Zod mirror declared structurally, a workload harness), which is exactly what the rules police in shipped boundaries. */
/**
 * One measured variant of the schema-compiler comparison, in its own process.
 *
 *   node --expose-gc bench/schema-compilers/worker.ts --variant <interpreted|jit-global|jit-selective|aot>
 *
 * Every import is dynamic and ordered, because the order is the thing under test: the compilers must be enabled before
 * the first schema is constructed, exactly as an app entry point would have to. A static import would load the fixtures
 * (which construct every schema) before the enable module, and the comparison would measure nothing.
 *
 * The last line the worker prints is `RESULT <json>`; `run.ts` parses it and aggregates across runs. What it records:
 *
 * - cold start: effect import, the compiler's own import, the fixtures import, the variant's setup, first decode per
 *   workload, and the total before the first value comes out;
 * - warm throughput and p50/p95/p99 per workload, valid and invalid, from one time-boxed loop each;
 * - compile cost: the setup step, and the first use of 200 schemas nobody validates with (what a global enable pays for
 *   schemas that do not pay it back);
 * - memory: heap after a forced GC at each stage, the end-of-run RSS, retained bytes for the setup, and bytes allocated
 *   per op;
 * - correctness: the decoded value (or the refusal) per workload, so `run.ts` can diff it against the baseline.
 */
import type { Schema, SchemaAST } from 'effect'
import { gc, measure, memory, outcome, type Rates } from './measure.ts'

type Variant = 'interpreted' | 'jit-global' | 'jit-selective' | 'aot'

const variantOf = (argv: ReadonlyArray<string>): Variant => {
  const index = argv.indexOf('--variant')
  const value = index === -1 ? '' : argv[index + 1]
  switch (value) {
    case 'interpreted':
    case 'jit-global':
    case 'jit-selective':
    case 'aot':
      return value
    default:
      throw new Error(`--variant must be one of interpreted, jit-global, jit-selective, aot (got ${JSON.stringify(value)})`)
  }
}

/** One workload as the fixture module hands it over. */
interface Fixture {
  readonly name: string
  readonly kind: 'decode' | 'encode' | 'is'
  readonly codec: Schema.Codec<any, any>
  readonly valid: unknown
  readonly invalid: unknown
}

/** A sync entry point per workload, built the way the codebase builds them: once, outside the hot path. */
interface Bound {
  readonly name: string
  readonly run: (input: unknown) => unknown
  readonly valid: unknown
  readonly invalid: unknown
}

const main = async () => {
  const variant = variantOf(process.argv)
  const timings: Record<string, number> = {}
  const clock = (label: string, started: number): void => {
    timings[label] = Math.round((performance.now() - started) * 1000) / 1000
  }

  let started = performance.now()
  const { Schema: SchemaModule } = await import('effect')
  clock('import.effect', started)

  // The compiler is enabled before anything constructs a schema: `SchemaJITCompiler/enable` is a side-effect import that
  // installs a registry-wide compiler, so it has to win the race against the first `Schema.Struct`.
  started = performance.now()
  let enableCompiler: undefined | ((ast: SchemaAST.AST) => void)
  if (variant === 'jit-global') {
    await import('effect/schema/SchemaJITCompiler/enable')
  } else if (variant === 'jit-selective') {
    enableCompiler = (await import('effect/schema/SchemaJITCompiler')).enable
  }
  if (variant === 'jit-global' || variant === 'jit-selective') clock('import.compiler', started)

  gc()
  const heapAfterEffect = memory()

  started = performance.now()
  const fixtures = await import('./fixtures.ts')
  clock('import.fixtures', started)

  gc()
  const heapAfterLoad = memory()

  // --- variant setup -----------------------------------------------------------------------------------------------
  started = performance.now()
  if (variant === 'jit-selective') {
    for (const workload of fixtures.workloads()) enableCompiler?.(workload.codec.ast)
  } else if (variant === 'aot') {
    const { install } = await import('./.generated/decoders.js')
    const { targetsOf } = await import('./targets.ts')
    // The order is the contract: `install` trusts the array matches the targets compiled, in the same order.
    install(targetsOf(fixtures.workloads()).map((target: { readonly ast: SchemaAST.AST }) => target.ast))
  }
  clock('setup', started)

  gc()
  const heapAfterSetup = memory()

  // --- bind the entry points the way the codebase does --------------------------------------------------------------
  started = performance.now()
  const bound: Bound[] = (fixtures.workloads() as ReadonlyArray<Fixture>).map(workload => {
    const codec = workload.codec as Schema.Codec<unknown, unknown>
    const run: (input: unknown) => unknown =
      workload.kind === 'encode'
        ? SchemaModule.encodeSync(codec)
        : workload.kind === 'is'
          ? SchemaModule.is(codec)
          : SchemaModule.decodeUnknownSync(codec)
    return { name: workload.name, run, valid: workload.valid, invalid: workload.invalid }
  })
  clock('bind', started)

  // --- first decode per workload: the synchronous fast path resolving for the first time ---------------------------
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

  // --- warm throughput -----------------------------------------------------------------------------------------------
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
          // The failure path is the measurement: building the issue tree is what it costs.
        }
      },
      { warmupMs: 40, measureMs: 200, maxSamples: 400_000 },
    )
    // Bytes allocated per op: no GC between the two reads, so the delta is what the loop asked the allocator for.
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

  // --- what a global enable costs schemas that are never reused ------------------------------------------------------
  const rareRuns = fixtures.rareSchemas().map((schema) => SchemaModule.decodeUnknownSync(schema))
  const rareFirst = performance.now()
  for (const run of rareRuns) run(fixtures.rarePayload)
  timings['rare.firstUseAll'] = Math.round((performance.now() - rareFirst) * 1000) / 1000
  const rareSecond = performance.now()
  for (const run of rareRuns) run(fixtures.rarePayload)
  timings['rare.secondUseAll'] = Math.round((performance.now() - rareSecond) * 1000) / 1000
  gc()
  const heapAfterRare = memory()

  // There is no public way to ask the registry whether a schema compiled: `effect/internal/*` is blocked by the
  // package's exports, so a compiled decoder is observable only through the throughput and first-use numbers above.
  // `run.ts` records which targets AOT refused, which is observable from `SchemaAOTCompiler.compile`.

  const beforeFirstValue = ['import.effect', 'import.compiler', 'import.fixtures', 'setup', 'bind'].reduce(
    (sum, key) => sum + (timings[key] ?? 0),
    0,
  )

  console.log(
    `RESULT ${JSON.stringify({
      variant,
      node: process.version,
      coldStart: { ...timings, firstDecode: cold, beforeFirstValue: Math.round(beforeFirstValue * 1000) / 1000 },
      memory: {
        heapAfterEffect,
        heapAfterLoad,
        heapAfterSetup,
        heapAfterRare,
        final: memory(),
        retainedSetup: heapAfterSetup.heap - heapAfterLoad.heap,
        retainedRare: heapAfterRare.heap - heapAfterSetup.heap,
      },
      allocations,
      valid,
      invalid,
      correctness,
    })} `,
  )
}

await main()
