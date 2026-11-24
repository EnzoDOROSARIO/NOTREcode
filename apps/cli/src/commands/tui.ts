import * as NodeTerminal from '@effect/platform-node/NodeTerminal'
import { localInvocation } from '@maocode/runtime'
import { kernelConnection, parseArguments, runTui, usage } from '@maocode/tui'
import { Config, Effect, Layer, Option } from 'effect'
import * as Terminal from 'effect/Terminal'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

export interface TuiOptions {
  readonly url: string | undefined
  readonly tokenEnv: string | undefined
  readonly color: string | undefined
  readonly mouse: boolean
}

// Esc, Ctrl+C and Ctrl+D are keys the TUI handles, so the terminal's input never ends on them.
const terminalLayer = Layer.effect(
  Terminal.Terminal,
  NodeTerminal.make(() => false),
)

/** The environment the TUI's argument parser reads: the token variable `--token-env` names and the color hints. */
const environment = (tokenEnv: string) =>
  Effect.gen(function* () {
    const names = [tokenEnv, 'NO_COLOR', 'COLORTERM', 'TERM']
    const values = yield* Effect.forEach(names, name => Effect.map(Config.option(Config.String(name)), value => [name, Option.getOrUndefined(value)] as const))
    return Object.fromEntries(values)
  }).pipe(Effect.orElseSucceed((): Readonly<Record<string, string | undefined>> => ({})))

/**
 * `mao tui`: the full-screen terminal UI. Locally it reuses this command's booted kernel (no second runtime); with
 * `--url` it drives a `mao serve` over the transport, the token read from the environment variable `--token-env` names.
 */
export const tui = (options: TuiOptions) =>
  Effect.gen(function* () {
    const argv = [
      ...(options.url === undefined ? [] : ['--url', options.url]),
      ...(options.tokenEnv === undefined ? [] : ['--token-env', options.tokenEnv]),
      ...(options.color === undefined ? [] : ['--color', options.color]),
      ...(options.mouse ? ['--mouse'] : []),
    ]
    const parsed = parseArguments(argv, yield* environment(options.tokenEnv ?? 'MAOCODE_TOKEN'))
    if (parsed._tag === 'Help') return yield* (yield* Output).line(usage)
    if (parsed._tag === 'Invalid') return yield* cliErrors.failure(parsed.message, 'Run `mao tui --help` for the flags.', 'invalid_value')
    const settings = parsed.options
    const url = settings.url
    if (url !== undefined) {
      const sdk = yield* Effect.promise(() => import('@maocode/sdk/client'))
      const client = yield* Effect.promise(() => sdk.connect(url, { token: settings.token ?? '' }))
      return yield* runTui({ connection: client.effect, color: settings.color, mouse: settings.mouse }).pipe(
        Effect.ensuring(client.effect.close),
        Effect.provide(terminalLayer),
      )
    }
    return yield* withCliRuntime(({ kernel, runtime, project }) => {
      const participant = runtime.config.participant
      const connection = kernelConnection({ kernel, participant, invocation: () => localInvocation({ participant, project }) })
      return runTui({ connection, color: settings.color, mouse: settings.mouse }).pipe(Effect.provide(terminalLayer))
    })
  })
