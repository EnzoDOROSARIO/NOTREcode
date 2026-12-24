/* oxlint-disable antislop/require-safety-comment-for-type-assertion, antislop/no-unknown-parameters, antislop/no-unknown-returns, antislop/no-unsafe-dictionary-type, antislop/no-known-value-widening, antislop/no-runtime-typeof -- verification/bench/ is evidence, not product code: these files intentionally type from the untyped shape each compiler actually receives (a decoded JSON value, a Zod mirror declared structurally, a workload harness), which is exactly what the rules police in shipped boundaries. */
/**
 * Runs the whole comparison: one isolated process per variant per run, pinned to the same cores, then one aggregated
 * table.
 *
 *   taskset -c 12-15 node verification/bench/schema-compilers/run.ts [--runs 5] [--only jit-global,jit-selective] [--cpus 12-15]
 *
 * What it does, in order:
 *
 * 1. Compiles the ahead-of-time module (`compile()`), writes it to `.generated/decoders.js`, and records what producing
 *    it cost. That is the build step AOT adds, so it is measured here rather than inside the `aot` worker.
 * 2. For each run and each variant, spawns `node --expose-gc worker.ts --variant <name>` under `taskset`, records
 *    `/proc/loadavg` before and after, and appends the worker's `RESULT` line to `results/measurements.jsonl`.
 * 3. Aggregates by median across runs and prints one table: absolute values, and the relative difference to the
 *    baseline.
 * 4. Diffs every variant's decoded value and refusal against the baseline, per workload, and reports any difference.
 *
 * It obeys the repo's rules (typechecked with the rest, Effect platform services, no `node:*` import).
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { compile } from './compile.ts'

const here = new URL('./', import.meta.url)
const repo = new URL('../../../', import.meta.url)
const node = process.execPath

const flag = (name: string): string | undefined => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

const runCount = Number(flag('--runs') ?? 5)
const cpus = flag('--cpus') ?? '12-15'
const only = flag('--only')
  ?.split(',')
  .map(part => part.trim())

interface Rates {
  readonly perSecond: number
  readonly p50: number
  readonly p95: number
  readonly p99: number
}

interface WorkerResult {
  readonly variant: string
  readonly coldStart: Record<string, number> & { readonly firstDecode: Record<string, number> }
  readonly memory: Record<string, unknown>
  readonly allocations: Record<string, number>
  readonly valid: Record<string, Rates>
  readonly invalid: Record<string, Rates>
  readonly correctness: Record<string, { valid: unknown; invalid: unknown }>
  readonly zod?: string
}

interface Sample {
  readonly variant: string
  readonly run: number
  readonly loadBefore: string
  readonly loadAfter: string
  readonly result: WorkerResult
}

const median = (values: ReadonlyArray<number>): number => {
  const sorted = values.toSorted((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length === 0) return Number.NaN
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? Number.NaN)
}

const medianOf = (values: ReadonlyArray<number | undefined>): number =>
  median(values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value)))

const ratio = (value: number, base: number): string => {
  if (!Number.isFinite(base) || base === 0 || !Number.isFinite(value)) return '—'
  const percent = (value / base - 1) * 100
  return `${percent >= 0 ? '+' : ''}${percent.toFixed(1)}%`
}
const fixed = (value: number, digits = 0): string => (Number.isFinite(value) ? value.toFixed(digits) : '—')
const kilobytes = (bytes: number): string => `${fixed(bytes / 1024, 1)} KiB`

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const results = new URL('results/', here)
  const measurements = new URL('measurements.jsonl', results)
  yield* fs.makeDirectory(results.pathname, { recursive: true })

  // --- the AOT build step ------------------------------------------------------------------------------------------
  const compilation = compile()
  yield* fs.makeDirectory(new URL('.generated/', here).pathname, { recursive: true })
  yield* fs.writeFileString(new URL('.generated/decoders.js', here).pathname, compilation.source)
  yield* Console.log(
    `aot build step: ${fixed(compilation.milliseconds, 2)} ms for ${compilation.targets} targets → ${kilobytes(compilation.bytes)} of JavaScript (${compilation.lines} lines); refused: ${compilation.refused.length === 0 ? 'none' : compilation.refused.join(', ')}`,
  )

  const load = yield* fs.readFileString('/proc/loadavg').pipe(
    Effect.map(text => text.trim()),
    Effect.orElseSucceed(() => 'unavailable'),
  )
  const machine = {
    cpus,
    load,
    node: process.version,
    cores: yield* fs.readFileString('/proc/cpuinfo').pipe(
      Effect.map(text => String(text.split('\n').filter(line => line.startsWith('processor')).length)),
      Effect.orElseSucceed(() => 'unknown'),
    ),
  }
  yield* Console.log(`machine: ${JSON.stringify(machine)}`)
  yield* Console.log(`runs: ${runCount}, pinned to cores ${cpus}`)

  const effectVariants = ['interpreted', 'jit-global', 'jit-selective', 'aot'] as const
  const zodVariants = ['runtime', 'global', 'selective'] as const
  const wanted = (variants: ReadonlyArray<string>, prefix: string): ReadonlyArray<string> =>
    only === undefined ? variants : variants.filter(variant => only.includes(`${prefix}${variant}`) || only.includes(variant))

  // --- one isolated process per run per variant --------------------------------------------------------------------
  const measureVariant = (variant: string, worker: string, prefix: string, run: number) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis
      const before = yield* fs.readFileString('/proc/loadavg').pipe(
        Effect.map(text => text.split(' ')[0] ?? '?'),
        Effect.orElseSucceed(() => '?'),
      )
      const output = yield* spawner
        .string(
          ChildProcess.make('taskset', ['-c', cpus, node, '--expose-gc', new URL(worker, here).pathname, '--variant', variant], {
            cwd: repo.pathname,
            stdout: 'pipe',
            stderr: 'inherit',
          }),
        )
        .pipe(Effect.orElseSucceed(() => ''))
      const after = yield* fs.readFileString('/proc/loadavg').pipe(
        Effect.map(text => text.split(' ')[0] ?? '?'),
        Effect.orElseSucceed(() => '?'),
      )
      const elapsed = (yield* Clock.currentTimeMillis) - started
      const line = output.split('\n').find(entry => entry.startsWith('RESULT '))
      if (line === undefined) {
        const skip = output.split('\n').find(entry => entry.startsWith('SKIP '))
        return skip === undefined
          ? ({ variant: `${prefix}${variant}`, error: `no RESULT line in ${elapsed} ms` } as const)
          : ({ variant: `${prefix}${variant}`, skip } as const)
      }
      const result = JSON.parse(line.slice('RESULT '.length)) as WorkerResult
      yield* fs.writeFileString(
        measurements.pathname,
        `${JSON.stringify({ at: new Date(yield* Clock.currentTimeMillis).toISOString(), machine, run, loadBefore: before, loadAfter: after, result })}\n`,
        { flag: 'a' },
      )

      return { variant: `${prefix}${variant}`, loadBefore: before, loadAfter: after, result } as const
    })

  const samples: Sample[] = []
  const skipped: string[] = []
  for (let run = 0; run < runCount; run++) {
    for (const variant of wanted(effectVariants, '')) {
      const outcome = yield* measureVariant(variant, 'worker.ts', '', run)
      if ('skip' in outcome) skipped.push(outcome.skip)
      else if ('error' in outcome) return yield* Effect.die(new Error(`${outcome.variant}: ${outcome.error}`))
      else samples.push({ ...outcome, run })
    }
    for (const variant of wanted(zodVariants, 'zod-')) {
      const outcome = yield* measureVariant(variant, 'zod-worker.ts', 'zod-', run)
      if ('skip' in outcome) skipped.push(outcome.skip)
      else if ('error' in outcome) return yield* Effect.die(new Error(`${outcome.variant}: ${outcome.error}`))
      else samples.push({ ...outcome, run })
    }
    yield* Console.log(`run ${run + 1}/${runCount} done (load ${samples.at(-1)?.loadAfter ?? '?'})`)
  }

  // --- aggregate, per family: an Effect row and its Zod mirror are not the same schema, so their ratios stay inside a
  // family and only the mirrored rows are compared across families.
  const variants = [...new Set(samples.map(sample => sample.variant))]
  const families = [
    { name: 'effect', variants: variants.filter(variant => !variant.startsWith('zod-')), baseline: 'interpreted' },
    { name: 'zod', variants: variants.filter(variant => variant.startsWith('zod-')), baseline: 'zod-runtime' },
  ]
  const byVariant = (variant: string) => samples.filter(sample => sample.variant === variant)
  const cold = (variant: string, key: string) => medianOf(byVariant(variant).map(sample => sample.result.coldStart[key]))
  const firstDecode = (variant: string, workload: string) => medianOf(byVariant(variant).map(sample => sample.result.coldStart.firstDecode[workload]))
  const rate = (variant: string, workload: string, which: 'valid' | 'invalid', key: keyof Rates) =>
    medianOf(byVariant(variant).map(sample => (which === 'valid' ? sample.result.valid[workload] : sample.result.invalid[workload])?.[key]))
  const allocation = (variant: string, workload: string) => medianOf(byVariant(variant).map(sample => sample.result.allocations[workload]))
  const heap = (variant: string, key: string) => medianOf(byVariant(variant).map(sample => (sample.result.memory[key] as { heap?: number } | undefined)?.heap))
  const workloadsOf = (variant: string): ReadonlyArray<string> => [...new Set(byVariant(variant).flatMap(sample => Object.keys(sample.result.valid)))]

  // --- correctness parity, inside a family: the baseline's value and refusal for every workload it covers -------------
  const mismatches: string[] = []
  for (const family of families) {
    const base = family.baseline
    const reference = byVariant(base)[0]
    if (reference === undefined) continue
    for (const variant of family.variants.filter(entry => entry !== base)) {
      for (const workload of workloadsOf(base)) {
        const mine = byVariant(variant)[0]?.result.correctness[workload]
        const theirs = reference.result.correctness[workload]
        if (mine !== undefined && JSON.stringify(mine) !== JSON.stringify(theirs))
          mismatches.push(`${variant} / ${workload}: ${JSON.stringify(mine).slice(0, 120)} vs ${JSON.stringify(theirs).slice(0, 120)}`)
      }
    }
  }

  // --- print -------------------------------------------------------------------------------------------------------
  yield* Console.log('')
  yield* Console.log('cold start (ms, median of runs)')
  yield* Console.log('  effect schema: import effect | compiler | fixtures | setup | bind | before first value')
  for (const variant of families[0]?.variants ?? []) {
    yield* Console.log(
      `  ${variant.padEnd(16)} ${fixed(cold(variant, 'import.effect'), 1).padStart(12)} | ${fixed(cold(variant, 'import.compiler'), 1).padStart(8)} | ${fixed(cold(variant, 'import.fixtures'), 2).padStart(8)} | ${fixed(cold(variant, 'setup'), 2).padStart(5)} | ${fixed(cold(variant, 'bind'), 2).padStart(4)} | ${fixed(cold(variant, 'beforeFirstValue'), 1).padStart(16)}`,
    )
  }
  const zodFamily = families[1]
  if (zodFamily !== undefined && zodFamily.variants.length > 0) {
    yield* Console.log('  zod reference: import zod | setup | bind | before first value')
    for (const variant of zodFamily.variants) {
      yield* Console.log(
        `  ${variant.padEnd(16)} ${fixed(cold(variant, 'import.zod'), 1).padStart(10)} | ${fixed(cold(variant, 'setup'), 2).padStart(5)} | ${fixed(cold(variant, 'bind'), 2).padStart(4)} | ${fixed(cold(variant, 'beforeFirstValue'), 1).padStart(16)}`,
      )
    }
  }

  for (const family of families) {
    if (family.variants.length === 0) continue
    const list = workloadsOf(family.baseline)
    yield* Console.log('')
    yield* Console.log(`throughput (ops/s) and ratio against ${family.baseline}, valid payloads`)
    yield* Console.log(`  ${'workload'.padEnd(22)}${family.variants.map(variant => variant.padStart(20)).join('')}`)
    for (const workload of list) {
      const base = rate(family.baseline, workload, 'valid', 'perSecond')
      yield* Console.log(
        `  ${workload.padEnd(22)}${family.variants.map(variant => `${Math.round(rate(variant, workload, 'valid', 'perSecond')).toLocaleString('en-US')} ${ratio(rate(variant, workload, 'valid', 'perSecond'), base)}`.padStart(20)).join('')}`,
      )
    }

    yield* Console.log('')
    yield* Console.log(`latency (µs) p50/p95/p99 and allocations (B/op) per op, valid payloads, ${family.name}`)
    for (const workload of list) {
      yield* Console.log(`  ${workload}`)
      for (const variant of family.variants) {
        yield* Console.log(
          `    ${variant.padEnd(16)} p50 ${fixed(rate(variant, workload, 'valid', 'p50'), 2).padStart(8)}  p95 ${fixed(rate(variant, workload, 'valid', 'p95'), 2).padStart(8)}  p99 ${fixed(rate(variant, workload, 'valid', 'p99'), 2).padStart(9)}  alloc ${fixed(allocation(variant, workload), 1).padStart(8)}`,
        )
      }
    }

    yield* Console.log('')
    yield* Console.log(`failure path (ops/s) and ratio against ${family.baseline}, invalid payload`)
    yield* Console.log(`  ${'workload'.padEnd(22)}${family.variants.map(variant => variant.padStart(20)).join('')}`)
    for (const workload of list) {
      const base = rate(family.baseline, workload, 'invalid', 'perSecond')
      yield* Console.log(
        `  ${workload.padEnd(22)}${family.variants.map(variant => `${Math.round(rate(variant, workload, 'invalid', 'perSecond')).toLocaleString('en-US')} ${ratio(rate(variant, workload, 'invalid', 'perSecond'), base)}`.padStart(20)).join('')}`,
      )
    }
  }

  yield* Console.log('')
  yield* Console.log('memory (KiB) and the 200-schema first-use cost (ms)')
  for (const variant of variants) {
    const retained = medianOf(byVariant(variant).map(sample => Number(sample.result.memory.retainedSetup ?? 0)))
    yield* Console.log(
      `  ${variant.padEnd(16)} retained setup ${kilobytes(retained).padStart(11)}  heap at end ${kilobytes(heap(variant, 'final')).padStart(11)}  rare first-use ${fixed(cold(variant, 'rare.firstUseAll'), 2).padStart(6)}  rare second-use ${fixed(cold(variant, 'rare.secondUseAll'), 2).padStart(5)}`,
    )
  }
  yield* Console.log(
    `  aot build step: ${fixed(compilation.milliseconds, 2)} ms, ${kilobytes(compilation.bytes)}, refused: ${compilation.refused.length === 0 ? 'none' : compilation.refused.join(', ')}`,
  )

  yield* Console.log('')
  yield* Console.log(
    mismatches.length === 0
      ? 'correctness: every variant matched its baseline value and refusal for all workloads'
      : `correctness: ${mismatches.length} mismatches\n  ${mismatches.join('\n  ')}`,
  )
  if (skipped.length > 0) yield* Console.log(`skipped: ${[...new Set(skipped)].join('; ')}`)

  // --- persist the aggregate for the README ------------------------------------------------------------------------
  const summary = {
    at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    machine,
    runs: runCount,
    compilation: {
      milliseconds: compilation.milliseconds,
      bytes: compilation.bytes,
      lines: compilation.lines,
      targets: compilation.targets,
      refused: compilation.refused,
    },
    mismatches,
    workloads: Object.fromEntries(families.map(family => [family.name, family.variants.length === 0 ? [] : workloadsOf(family.baseline)])),
    variants: Object.fromEntries(
      variants.map(variant => [
        variant,
        {
          family: variant.startsWith('zod-') ? 'zod' : 'effect',
          coldStart: Object.fromEntries([...new Set(samples.flatMap(sample => Object.keys(sample.result.coldStart)))].map(key => [key, cold(variant, key)])),
          firstDecode: Object.fromEntries(workloadsOf(variant).map(workload => [workload, firstDecode(variant, workload)])),
          throughput: Object.fromEntries(workloadsOf(variant).map(workload => [workload, rate(variant, workload, 'valid', 'perSecond')])),
          latency: Object.fromEntries(
            workloadsOf(variant).map(workload => [
              workload,
              { p50: rate(variant, workload, 'valid', 'p50'), p95: rate(variant, workload, 'valid', 'p95'), p99: rate(variant, workload, 'valid', 'p99') },
            ]),
          ),
          failureThroughput: Object.fromEntries(workloadsOf(variant).map(workload => [workload, rate(variant, workload, 'invalid', 'perSecond')])),
          allocations: Object.fromEntries(workloadsOf(variant).map(workload => [workload, allocation(variant, workload)])),
          retainedSetupBytes: medianOf(byVariant(variant).map(sample => Number(sample.result.memory.retainedSetup ?? 0))),
          finalHeapBytes: heap(variant, 'final'),
          loads: byVariant(variant).map(sample => `${sample.loadBefore}→${sample.loadAfter}`),
        },
      ]),
    ),
  }
  yield* fs.writeFileString(new URL('summary.json', results).pathname, `${JSON.stringify(summary, null, 2)}\n`)
  yield* Console.log('')
  yield* Console.log(`wrote ${measurements.pathname} and ${new URL('summary.json', results).pathname}`)
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
