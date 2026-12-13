/* oxlint-disable antislop/require-safety-comment-for-type-assertion, antislop/no-unknown-parameters, antislop/no-unknown-returns, antislop/no-unsafe-dictionary-type, antislop/no-known-value-widening, antislop/no-runtime-typeof -- verification/bench/ is evidence, not product code: these files intentionally type from the untyped shape each compiler actually receives (a decoded JSON value, a Zod mirror declared structurally, a workload harness), which is exactly what the rules police in shipped boundaries. */
/**
 * The async entry points the codebase actually calls, measured directly.
 *
 *   node --expose-gc verification/bench/schema-compilers/async-path.ts --variant <interpreted|jit-global|jit-selective>
 *
 * `worker.ts` measures the synchronous decoders because that is where a compiled fast path shows itself without an
 * Effect runtime in the way. Most of NOTREcode validates through `Schema.decodeUnknownEffect` (1366 call sites against 220
 * `decodeUnknownSync`), and that path runs the same compiled `decode` operation: `SchemaParser.decodeUnknownEffect` →
 * `run` → `CompilerRegistry.resolve(ast).parser`, and a `CompilerEntry`'s `parser` is `withDecode(decode, …)`. So this
 * script closes the honesty gap: it times the exported `decodeClientFrame`, `decodeServerFrame` and `decodeHello`
 * through `Effect.runSync`, and a trivial `Effect.succeed` alongside them, so the reader can see how much of the wall
 * time is validation and how much is the Effect runtime every variant pays equally.
 */
import { Effect, Record, type Types } from 'effect'
import { gc, measure, memory, type Rates } from './measure.ts'

const variantOf = (argv: ReadonlyArray<string>): 'interpreted' | 'jit-global' | 'jit-selective' => {
  const index = argv.indexOf('--variant')
  const value = index === -1 ? '' : argv[index + 1]
  if (value === 'interpreted' || value === 'jit-global' || value === 'jit-selective') return value
  throw new Error(`--variant must be interpreted, jit-global or jit-selective (got ${JSON.stringify(value)})`)
}

const main = async () => {
  const variant = variantOf(process.argv)
  const timings: Types.Mutable<Record.ReadonlyRecord<string, number>> = {}

  let started = performance.now()
  await import('effect')
  timings['import.effect'] = performance.now() - started
  started = performance.now()
  if (variant === 'jit-global') await import('effect/schema/SchemaJITCompiler/enable')
  else if (variant === 'jit-selective') await import('effect/schema/SchemaJITCompiler')
  timings['import.compiler'] = performance.now() - started

  started = performance.now()
  const transport = await import('../../../packages/transport/src/protocol.ts')
  const languageHost = await import('../../../packages/language-host/src/protocol.ts')
  timings['import.protocols'] = performance.now() - started

  started = performance.now()
  if (variant === 'jit-selective') {
    const { enable } = await import('effect/schema/SchemaJITCompiler')
    for (const codec of [transport.ClientFrame, transport.ServerFrame, languageHost.Hello, languageHost.PluginFrame]) enable(codec.ast)
  }
  timings['setup'] = performance.now() - started

  gc()
  const heapAfterSetup = memory()

  const invoke = JSON.stringify({ _tag: 'Invoke', id: 'r-1', operation: 'threads.list', input: { limit: 50 } })
  const welcome = JSON.stringify({
    _tag: 'Welcome',
    participant: { id: 'web-1', kind: 'human', installation: 'bench' },
    generation: {
      id: 7,
      identity: 'sha256:8f14e45fceea167a5a36dedd4bea2543',
      plugins: [{ id: 'agent-loop', version: '0.0.0' }],
      changes: { added: [], removed: [], changed: [] },
      diagnostics: [],
    },
    protocol: 2,
    contracts: { 'threads.list': 'sha256:1' },
    limits: { maxFrameBytes: 1048576, maxInFlight: 32 },
  })
  // `decodeHello` is `decodeUnknownEffect(Hello)`, not a JSON-string codec: it takes the object.
  const hello = {
    protocol: 1,
    plugin: { id: 'bench-plugin', version: '1.2.3' },
    operations: Array.from({ length: 8 }, (_, index) => ({
      id: `bench.op${index}`,
      kind: 'query',
      description: `Operation ${index}: enough words to pass.`,
      input: {},
      output: {},
    })),
    contributions: Array.from({ length: 6 }, (_, index) => ({ name: `contribution-${index}`, operation: `bench.op${index}`, phase: 'impl', band: 'default' })),
  }

  // `Effect.runSync` around the real decoders: the Effect runtime cost is in every number below, in all three variants.
  const workloads: ReadonlyArray<{ name: string; run: () => void }> = [
    { name: 'effect-runtime-only', run: () => Effect.runSync(Effect.succeed(1)) },
    { name: 'decodeClientFrame (Invoke)', run: () => Effect.runSync(transport.decodeClientFrame(invoke)) },
    {
      name: 'decodeClientFrame (Hello)',
      run: () => Effect.runSync(transport.decodeClientFrame(JSON.stringify({ _tag: 'Hello', token: 'tok', protocol: { min: 1, max: 2 } }))),
    },
    { name: 'decodeServerFrame (Welcome)', run: () => Effect.runSync(transport.decodeServerFrame(welcome)) },
    { name: 'decodeHello', run: () => Effect.runSync(languageHost.decodeHello(hello)) },
    { name: 'encodeServerFrame', run: () => transport.encodeServerFrame({ _tag: 'Complete', id: 'r-1' }) },
  ]

  const rates: Types.Mutable<Record.ReadonlyRecord<string, Rates>> = {}
  for (const workload of workloads) {
    try {
      workload.run()
    } catch (error) {
      console.log(`FAILED ${workload.name}: ${String((error as Error).message).slice(0, 160)}`)
      continue
    }
    // Three times, median per field: this box runs other agents, and a single 300 ms loop swings 30% run to run.
    const repeats = [0, 1, 2].map(() => measure(workload.run, { warmupMs: 100, measureMs: 300, maxSamples: 400_000 }))
    const medianOf = (pick: (rates: Rates) => number) => {
      const sorted = repeats.map(pick).toSorted((left, right) => left - right)
      return sorted[1] ?? Number.NaN
    }
    rates[workload.name] = {
      ops: medianOf(entry => entry.ops),
      milliseconds: medianOf(entry => entry.milliseconds),
      perSecond: medianOf(entry => entry.perSecond),
      mean: medianOf(entry => entry.mean),
      p50: medianOf(entry => entry.p50),
      p95: medianOf(entry => entry.p95),
      p99: medianOf(entry => entry.p99),
    }
  }

  console.log(
    `RESULT ${JSON.stringify({
      variant,
      coldStart: Record.map(timings, value => Math.round(value * 1000) / 1000),
      retainedSetupBytes: memory().heap - heapAfterSetup.heap,
      rates,
    })}`,
  )
}

await main()
