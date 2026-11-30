import { Host } from '@maocode/host'
import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

interface ProviderSmokeOptions {
  readonly id: string
  readonly title: string
  /** A cheap model of that provider, and the variable its key lives in: named in the report, never printed. */
  readonly model: string
  readonly keyEnv: string
  readonly ledger: string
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
      yield* Checks.requireThat(
        result.exitCode === 0,
        `${options.model} smoke exited ${result.exitCode}`,
        `${Checks.tail(result.stdout, result.stderr)}\n→ run: SMOKE_MODEL=${options.model} node plugins/models/smoke.ts`,
      )
      yield* Checks.requireThat(
        result.stdout.includes('"Finish"'),
        'the stream carried no Finish part: the provider answered but the turn did not complete',
        Checks.quote(result.stdout),
      )
      yield* Checks.requireThat(result.stdout.includes('usage:'), 'no usage was recorded for the real call', Checks.quote(result.stdout))
      return Checks.passed(`${options.model} answered a live request: a Finish part and recorded usage`, Checks.quote(result.stdout, 4))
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

export const deepseekFlash = providerSmoke(deepseekFlashOptions)

export const anthropicHaiku = providerSmoke(anthropicHaikuOptions)
