/* oxlint-disable antislop/require-safety-comment-for-type-assertion, antislop/no-unknown-parameters, antislop/no-unknown-returns, antislop/no-unsafe-dictionary-type, antislop/no-known-value-widening, antislop/no-runtime-typeof -- verification/bench/ is evidence, not product code: these files intentionally type from the untyped shape each compiler actually receives (a decoded JSON value, a Zod mirror declared structurally, a workload harness), which is exactly what the rules police in shipped boundaries. */
/**
 * What happens where runtime code generation is refused: the web UI under a strict CSP, and workerd, which blocks
 * `new Function` outright.
 *
 *   node --disallow-code-generation-from-strings --expose-gc verification/bench/schema-compilers/csp.ts --variant <interpreted|jit-global|jit-selective|aot>
 *
 * Node's `--disallow-code-generation-from-strings` makes `new Function` throw `EvalError: Code generation from strings
 * disallowed for this context`, which is the same refusal a CSP without `unsafe-eval` gives. The JIT compiler probes for
 * exactly that (`SchemaJITCompiler.compiler` calls `globalThis.Function("return true")` once and sets `supported`), so
 * this run answers three questions with numbers rather than reading:
 *
 * 1. does a decode still produce the same value and the same refusal? (it must: the compiler returns `undefined` and the
 *    interpreter serves the parse)
 * 2. what does the JIT import cost here? (the bytes, and nothing else)
 * 3. does the AOT module work at full speed, since it never calls `new Function`?
 *
 * Run the same variants without the flag for the contrast; `run.ts` already has those numbers.
 */
import type { Schema } from 'effect'
import { gc, measure, outcome, type Rates } from './measure.ts'

const variantOf = (argv: ReadonlyArray<string>): 'interpreted' | 'jit-global' | 'jit-selective' | 'aot' => {
  const index = argv.indexOf('--variant')
  const value = index === -1 ? '' : argv[index + 1]
  if (value === 'interpreted' || value === 'jit-global' || value === 'jit-selective' || value === 'aot') return value
  throw new Error(`--variant must be interpreted, jit-global, jit-selective or aot (got ${JSON.stringify(value)})`)
}

const codeGeneration = (): string => {
  try {
    globalThis.Function('return true')()
    return 'allowed'
  } catch (error) {
    return `blocked (${(error as Error).constructor.name})`
  }
}

const main = async () => {
  const variant = variantOf(process.argv)
  let started = performance.now()
  const { Schema: SchemaModule } = await import('effect')
  const importEffect = performance.now() - started

  started = performance.now()
  if (variant === 'jit-global') await import('effect/schema/SchemaJITCompiler/enable')
  const importCompiler = performance.now() - started

  const fixtures = await import('./fixtures.ts')
  started = performance.now()
  if (variant === 'jit-selective') {
    const { enable } = await import('effect/schema/SchemaJITCompiler')
    for (const workload of fixtures.workloads() as ReadonlyArray<{ codec: Schema.Codec<any, any> }>) enable(workload.codec.ast)
  } else if (variant === 'aot') {
    const { install } = await import('./.generated/decoders.js')
    const { targetsOf } = await import('./targets.ts')
    install(targetsOf(fixtures.workloads() as never).map((target: { ast: unknown }) => target.ast))
  }
  const setup = performance.now() - started

  // The interesting part: this run's numbers are only meaningful if the flag really blocked code generation.
  const blocked = codeGeneration()

  const results: Record<string, Rates> = {}
  const correctness: Record<string, unknown> = {}
  for (const workload of fixtures.workloads() as ReadonlyArray<{
    name: string
    kind: 'decode' | 'encode' | 'is'
    codec: Schema.Codec<any, any>
    valid: unknown
    invalid: unknown
  }>) {
    const run =
      workload.kind === 'encode'
        ? SchemaModule.encodeSync(workload.codec)
        : workload.kind === 'is'
          ? SchemaModule.is(workload.codec)
          : SchemaModule.decodeUnknownSync(workload.codec)
    correctness[workload.name] = { valid: outcome(run, workload.valid), invalid: outcome(run, workload.invalid) }
    results[workload.name] = measure(() => run(workload.valid), { warmupMs: 80, measureMs: 250, maxSamples: 400_000 })
  }
  gc()

  console.log(
    `RESULT ${JSON.stringify({
      variant,
      codeGeneration: blocked,
      coldStart: {
        importEffect: Math.round(importEffect * 100) / 100,
        importCompiler: Math.round(importCompiler * 100) / 100,
        setup: Math.round(setup * 100) / 100,
      },
      rates: results,
      correctness,
    })}`,
  )
}

await main()
