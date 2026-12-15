/**
 * `pnpm run eval -- [--dry] [--model provider/name] [--modes tools,codemode] [--tasks a,b] [--key-env NAME]
 * [--base-url URL] [--price in,out[,cached]] [--repeat N] [--max-steps N] [--timeout-ms N] [--out DIR]`
 *
 * Never part of `pnpm test`: a real run spends tokens. See verification/evals/README.md.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Config, Console, Effect, Option, Schema, Stdio } from 'effect'
import { type EvalMode, evalModes, type EvalOptions, priceWarnings, runEval } from './runner.ts'

/** DeepSeek's own API id for the cheap vision model, which `@notrecode/models` prices: no `--price` needed. */
export const defaultModel = 'deepseek/deepseek-flash'

const Flags = Schema.Struct({
  dry: Schema.Boolean,
  model: Schema.String,
  modes: Schema.Array(Schema.Literals(evalModes)),
  tasks: Schema.optionalKey(Schema.Array(Schema.String)),
  keyEnv: Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u)),
  baseUrl: Schema.optionalKey(Schema.String),
  price: Schema.optionalKey(Schema.Struct({ input: Schema.Finite, output: Schema.Finite, cachedInput: Schema.Finite })),
  repeat: Schema.Finite,
  maxSteps: Schema.Int.check(Schema.isGreaterThan(0)),
  timeoutMs: Schema.Int.check(Schema.isGreaterThan(0)),
  outDir: Schema.String,
})

const list = (value: string | undefined) =>
  value
    ?.split(',')
    .map(item => item.trim())
    .filter(item => item.length > 0)

const parse = (args: ReadonlyArray<string>) => {
  const values = new Map<string, string>()
  const switches = new Set<string>()
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? ''
    if (!arg.startsWith('--')) continue
    const [name = '', inline] = arg.slice(2).split('=', 2)
    const next = args[index + 1]
    if (inline !== undefined) values.set(name, inline)
    else if (next !== undefined && !next.startsWith('--')) {
      values.set(name, next)
      index++
    } else switches.add(name)
  }
  const prices = list(values.get('price'))?.map(Number)
  const model = values.get('model') ?? defaultModel
  const base = {
    dry: switches.has('dry'),
    model,
    modes: list(values.get('modes')) ?? [...evalModes],
    keyEnv:
      values.get('key-env') ??
      `${model
        .slice(0, Math.max(0, model.indexOf('/')))
        .toUpperCase()
        .replaceAll('-', '_')}_API_KEY`,
    repeat: Number(values.get('repeat') ?? 1),
    maxSteps: Number(values.get('max-steps') ?? 30),
    timeoutMs: Number(values.get('timeout-ms') ?? 300_000),
    outDir: values.get('out') ?? 'verification/evals/results',
  }
  // Optional flags are present only when given; the Flags schema decodes the whole object once.
  const optional: Array<readonly [string, typeof Schema.Json.Type]> = []
  const tasks = list(values.get('tasks'))
  const baseUrl = values.get('base-url')
  if (tasks !== undefined) optional.push(['tasks', tasks])
  if (baseUrl !== undefined) optional.push(['baseUrl', baseUrl])
  if (prices !== undefined)
    optional.push(['price', { input: prices[0] ?? Number.NaN, output: prices[1] ?? Number.NaN, cachedInput: prices[2] ?? prices[0] ?? Number.NaN }])
  return { ...base, ...Object.fromEntries(optional) }
}

class MissingKey extends Schema.TaggedError<MissingKey>()('MissingKey', { message: Schema.String }) {}

/** `--repeat` is a small whole number; a Schema bound would report the number, not the flag to fix. */
class BadRepeat extends Schema.TaggedError<BadRepeat>()('BadRepeat', { message: Schema.String }) {}

const main = Effect.gen(function* () {
  const flags = yield* Schema.decodeUnknownEffect(Flags)(parse(yield* (yield* Stdio.Stdio).args))
  const modes: ReadonlyArray<EvalMode> = flags.modes
  const options: EvalOptions = { ...flags, modes }
  if (!Number.isInteger(flags.repeat) || flags.repeat < 1 || flags.repeat > 20)
    return yield* new BadRepeat({ message: '--repeat takes a whole number from 1 to 20.' })
  // Without the key every model call fails as missing-account; stop before spending a run on that.
  if (!options.dry && Option.isNone(yield* Effect.option(Config.Redacted(options.keyEnv))))
    return yield* new MissingKey({
      message: `${options.keyEnv} is not set. Export it with the provider's API key, pass --key-env NAME for another variable, or add --dry for the scripted run.`,
    })
  yield* Console.log(`eval ${options.dry ? 'dry run (scripted model)' : options.model} · modes ${modes.join(', ')} · key secret:${options.keyEnv}`)
  for (const warning of priceWarnings(options)) yield* Console.error(warning)
  const outcome = yield* runEval(options)
  yield* Console.log(outcome.summary)
  yield* Console.log(`results: ${outcome.json}\nsummary: ${outcome.markdown}`)
})

main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
