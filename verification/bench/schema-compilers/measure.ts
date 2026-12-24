/* oxlint-disable antislop/no-export-bag, antislop/require-safety-comment-for-type-assertion, antislop/no-unknown-parameters, antislop/no-unknown-returns, antislop/no-unsafe-dictionary-type, antislop/no-known-value-widening, antislop/no-runtime-typeof -- verification/bench/ is evidence, not product code: these files intentionally type from the untyped shape each compiler actually receives (a decoded JSON value, a Zod mirror declared structurally, a workload harness), which is exactly what the rules police in shipped boundaries; the four helpers are one measuring toolkit, not a public bag. */
import type { SchemaAST } from 'effect'

/**
 * The measuring primitives both workers share: a time-boxed loop with per-call samples, a forced GC, and the memory
 * probe. Kept here so the Effect-Schema worker and the Zod reference worker measure the same way; a comparison whose two
 * sides were timed differently measures the harness, not the compilers.
 */

/** The module `run.ts` compiles ahead of time: `install` takes the targets' ASTs in the order they were compiled. */
interface GeneratedDecoders {
  readonly install: (asts: ReadonlyArray<SchemaAST.AST>) => void
}

/** Loads the generated module by URL: it is git-ignored, so a clean checkout has no file a static path could name. */
export const generatedDecoders = (): Promise<GeneratedDecoders> => import(new URL('.generated/decoders.js', import.meta.url).href)

/** Latency percentiles in microseconds, plus the throughput the same loop produced. */
export interface Rates {
  readonly ops: number
  readonly milliseconds: number
  readonly perSecond: number
  readonly mean: number
  readonly p50: number
  readonly p95: number
  readonly p99: number
}

export interface Memory {
  readonly rss: number
  readonly heap: number
  readonly external: number
}

/** Two passes: the first collects the garbage the second one's own bookkeeping can then collect. */
export const gc = (): void => {
  globalThis.gc?.()
  globalThis.gc?.()
}

export const memory = (): Memory => {
  const usage = process.memoryUsage()
  return { rss: usage.rss, heap: usage.heapUsed, external: usage.external }
}

const percentile = (sorted: Float64Array, fraction: number): number => {
  if (sorted.length === 0) return 0
  const position = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[position] ?? 0
}

/**
 * Times one callable: a fixed warmup, then a time-boxed loop that keeps every duration for the percentiles.
 *
 * The deadline is checked every 64 calls rather than every call, so a sub-microsecond workload does not pay clock
 * arithmetic on every op. Every variant pays the same timer overhead, which is what keeps the comparison fair.
 */
export const measure = (call: () => unknown, options: { readonly warmupMs: number; readonly measureMs: number; readonly maxSamples: number }): Rates => {
  const warmupEnd = performance.now() + options.warmupMs
  while (performance.now() < warmupEnd) call()
  const samples = new Float64Array(options.maxSamples)
  let sampled = 0
  let ops = 0
  const started = performance.now()
  const deadline = started + options.measureMs
  let now = started
  for (;;) {
    const before = performance.now()
    call()
    now = performance.now()
    if (sampled < samples.length) samples[sampled++] = (now - before) * 1000
    ops++
    if ((ops & 63) === 0 && now >= deadline) break
  }
  const milliseconds = now - started
  const sorted = samples.subarray(0, sampled).slice()
  sorted.sort()
  let total = 0
  for (let index = 0; index < sorted.length; index++) total += sorted[index] ?? 0
  const round = (value: number) => Math.round(value * 1000) / 1000
  return {
    ops,
    milliseconds: Math.round(milliseconds * 100) / 100,
    perSecond: Math.round((ops / milliseconds) * 1000),
    mean: round(total / Math.max(1, sorted.length)),
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
  }
}

/**
 * A string whose equality means "the same value or the same error", without keeping a whole decoded tree per variant:
 * `JSON.stringify` preserves key order and distinguishes `undefined`, so it is the cheapest exact enough digest here.
 */
const digest = (value: unknown): string => {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))
  return text.length > 400 ? `${text.slice(0, 400)}…${text.length}` : text
}

/** What one call did: the decoded value, or the refusal's tag and message. The digest is the parity check. */
export const outcome = (run: (input: unknown) => unknown, input: unknown): unknown => {
  try {
    return { ok: digest(run(input)) }
  } catch (error) {
    const tag = typeof error === 'object' && error !== null && '_tag' in error ? String(error._tag) : 'unknown'
    return { refused: `${tag}:${digest(String((error as Error)?.message ?? error))}` }
  }
}
