import { Host } from '@notrecode/host'
import { Effect, Option, Schema } from 'effect'
import { type Check, type CheckResult, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

interface ProviderSmokeOptions {
  readonly id: string
  readonly title: string
  /** A cheap model of that provider, and the variable its key lives in: named in the report, never printed. */
  readonly model: string
  readonly keyEnv: string
  readonly ledger: string
}

/** What one smoke script printed. A check judges this, so a test judges a recorded run the same way, without a key. */
export interface SmokeRun {
  readonly model: string
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/**
 * A verdict before it becomes an Effect: `ok` carries the result the report prints, and the other arm the failure the
 * runner records. The conditions live here, once, so the fixture tests in `verification/test/models-check.test.ts` fail
 * exactly when a live run would.
 */
export type Judgement = { readonly ok: true; readonly result: CheckResult } | { readonly ok: false; readonly failure: CheckFailure }

/** The `Finish.usage` of one call, as `plugins/models/smoke-cache.ts` prints it: a `TokenUsage`, all four counts. */
const CallUsage = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
})
type CallUsage = typeof CallUsage.Type

const better = (detail: string, evidence: string): Judgement => ({ ok: true, result: Checks.passed(detail, evidence) })
const worse = (message: string, evidence?: string): Judgement => ({
  ok: false,
  failure: evidence === undefined ? new CheckFailure({ message }) : new CheckFailure({ message, evidence }),
})

/**
 * What each title in this file promises, as a pure judgement over the script's output. plans/17 M1/M2: a real turn
 * streams a **tool call** and **measured usage**, not just a `Finish`; X5: the 4 chars/token estimate the scripted
 * provider bills with stays within a factor of two of what the provider measured.
 */
export class ModelSmoke {
  /** How far the estimate may sit from the measured input, either way. `plugins/models/smoke.ts` prints both. */
  static readonly estimateRatio = { low: 0.5, high: 2 } as const

  /** `estimate: 30 measured: 26`: the line `plugins/models/smoke.ts` prints after its turn. */
  static estimate(stdout: string): { readonly estimated: number; readonly measured: number; readonly ratio: number } | undefined {
    const line = /^estimate: (\d+) measured: (\d+)$/m.exec(stdout)
    if (line === null) return undefined
    const estimated = Number(line[1])
    const measured = Number(line[2])
    return { estimated, measured, ratio: estimated === 0 ? Number.POSITIVE_INFINITY : measured / estimated }
  }

  /** Every `usage call <n>:` line the cache smoke printed, in order: what each call reported it consumed. */
  static cacheCalls(stdout: string): ReadonlyArray<CallUsage> {
    const calls: Array<CallUsage> = []
    for (const line of stdout.matchAll(/^usage call (\d+): (\{.*\})$/gm)) {
      const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(CallUsage))(line[2])
      if (Option.isSome(decoded)) calls.push(decoded.value)
    }
    return calls
  }

  /**
   * plans/17 CX1/CX2: the same ≥ 2 048-token prefix sent twice must be served from the provider's cache the second
   * time. Anthropic writes the breakpoints the provider marks and DeepSeek caches automatically, so both only have to
   * show the hit: a cached count above zero on the second call.
   */
  static cache(run: SmokeRun): Judgement {
    const quote = Checks.quote(run.stdout, 4)
    if (run.exitCode !== 0)
      return worse(
        `${run.model} cache smoke exited ${run.exitCode}`,
        `${Checks.tail(run.stdout, run.stderr)}\n→ run: SMOKE_MODEL=${run.model} node plugins/models/smoke-cache.ts`,
      )
    const calls = ModelSmoke.cacheCalls(run.stdout)
    const second = calls[1]
    if (second === undefined) return worse(`the cache smoke printed usage for one call, not two: both calls have to report usage to compare them`, quote)
    if (second.cachedTokens === 0)
      return worse(
        `the second identical prompt read nothing from the cache (cachedTokens 0 of ${second.inputTokens} input tokens): the provider did not serve the prefix back`,
        quote,
      )
    return better(
      `${run.model} read ${second.cachedTokens} of the second call's ${second.inputTokens} prompt tokens from its cache (first call: ${calls[0]?.cachedTokens ?? 0})`,
      quote,
    )
  }

  static turn(run: SmokeRun): Judgement {
    const quote = Checks.quote(run.stdout, 4)
    if (run.exitCode !== 0)
      return worse(
        `${run.model} smoke exited ${run.exitCode}`,
        `${Checks.tail(run.stdout, run.stderr)}\n→ run: SMOKE_MODEL=${run.model} node plugins/models/smoke.ts`,
      )
    if (!run.stdout.includes('"Finish"')) return worse('the stream carried no Finish part: the provider answered but the turn did not complete', quote)
    if (!run.stdout.includes('"_tag":"ToolCall"'))
      return worse(
        `the turn never called the offered tool: no part with "_tag":"ToolCall" in the stream, so ${run.model} was not shown to follow a tool schema`,
        quote,
      )
    if (!run.stdout.includes('usage: [{'))
      return worse('no usage was recorded for the real call: the usage report came back empty, so no token was measured', quote)
    const estimate = ModelSmoke.estimate(run.stdout)
    if (estimate === undefined) return worse('the smoke printed no "estimate: <n> measured: <n>" line: X5 stays unproven', quote)
    if (estimate.measured === 0) return worse(`the Finish carried no input tokens, so the estimate has nothing to be compared with`, quote)
    const { low, high } = ModelSmoke.estimateRatio
    if (estimate.ratio < low || estimate.ratio > high)
      return worse(
        `the provider measured ${estimate.measured} input tokens for a 4 chars/token estimate of ${estimate.estimated}: a measured/estimate ratio of ${estimate.ratio.toFixed(2)}×, outside ${low}–${high}×`,
        quote,
      )
    return better(
      `${run.model} answered a live request: a Finish, a ToolCall and recorded usage; the provider measured ${estimate.measured} input tokens for an estimate of ${estimate.estimated} (${estimate.ratio.toFixed(2)}×)`,
      quote,
    )
  }
}

/**
 * `plugins/models/README.md` Open 10: "the real-provider smoke script was not run against a live API in this build (no
 * keys in the environment); provider wiring is covered by a local HTTP server speaking each protocol". The script exists
 * (`plugins/models/smoke.ts`), so the periodic check runs it and reads the streamed parts and the recorded usage.
 */
const providerSmoke = (options: ProviderSmokeOptions): Check => ({
  id: options.id,
  title: options.title,
  cost: 'tokens',
  ledger: options.ledger,
  requires: { env: [options.keyEnv], note: `needs a real ${options.keyEnv} (one cheap turn)` },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: ['plugins/models/smoke.ts'],
        cwd: context.repoRoot,
        env: { SMOKE_MODEL: options.model },
        timeoutMs: 180_000,
      })

      const judged = ModelSmoke.turn({ model: options.model, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr })
      return judged.ok ? judged.result : yield* Effect.fail(judged.failure)
    }),
})

/**
 * plans/17 CX1/CX2: one ≥ 2 048-token prefix sent twice, so the second call's `cachedTokens` proves the provider served
 * it from its cache. `plugins/models/smoke-cache.ts` prints both finishes' usage; a few cents per run.
 */
const providerCacheSmoke = (options: ProviderSmokeOptions): Check => ({
  id: options.id,
  title: options.title,
  cost: 'tokens',
  ledger: options.ledger,
  requires: { env: [options.keyEnv], note: `needs a real ${options.keyEnv} (two cheap calls over one long prefix)` },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: ['plugins/models/smoke-cache.ts'],
        cwd: context.repoRoot,
        env: { SMOKE_MODEL: options.model },
        timeoutMs: 180_000,
      })

      const judged = ModelSmoke.cache({ model: options.model, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr })
      return judged.ok ? judged.result : yield* Effect.fail(judged.failure)
    }),
})

const deepseekFlashOptions: ProviderSmokeOptions = {
  id: 'models/deepseek-flash',
  title: 'A real DeepSeek flash turn streams parts, a tool call and usage',
  model: 'deepseek/deepseek-flash',
  keyEnv: 'DEEPSEEK_API_KEY',
  ledger: 'M1',
}

const anthropicHaikuOptions: ProviderSmokeOptions = {
  id: 'models/anthropic-haiku',
  title: 'A real Anthropic haiku turn streams parts, a tool call and usage',
  model: 'anthropic/claude-haiku-4-5',
  keyEnv: 'ANTHROPIC_API_KEY',
  ledger: 'M2',
}

/**
 * Every model a periodic check asks a real provider for, as data: `verification/test/models-check.test.ts` reads each
 * one back out of its provider's catalog, which is how a gateway name (`deepseek/deepseek-v4.1-flash`, which
 * `api.deepseek.com` never serves) is caught without a key.
 */
export const providerSmokes: ReadonlyArray<ProviderSmokeOptions> = [deepseekFlashOptions, anthropicHaikuOptions]

const deepseekCacheOptions: ProviderSmokeOptions = {
  id: 'models/deepseek-cache',
  title: 'DeepSeek serves a repeated 2 048-token prefix from its automatic cache',
  model: 'deepseek/deepseek-flash',
  keyEnv: 'DEEPSEEK_API_KEY',
  ledger: 'CX1',
}

const anthropicCacheOptions: ProviderSmokeOptions = {
  id: 'models/anthropic-cache',
  title: 'Anthropic serves the cache breakpoints’ prefix back on the second identical call',
  model: 'anthropic/claude-haiku-4-5',
  keyEnv: 'ANTHROPIC_API_KEY',
  ledger: 'CX2',
}

/** The cache smokes, as data, for the same keyless catalog check the turn smokes get. */
export const cacheSmokes: ReadonlyArray<ProviderSmokeOptions> = [deepseekCacheOptions, anthropicCacheOptions]

export const deepseekFlash = providerSmoke(deepseekFlashOptions)

export const anthropicHaiku = providerSmoke(anthropicHaikuOptions)

export const deepseekCache = providerCacheSmoke(deepseekCacheOptions)

export const anthropicCache = providerCacheSmoke(anthropicCacheOptions)
