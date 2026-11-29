import { presentation } from '@maocode/cli-plugin/presentation'
import { mcpServersAdd, type ServerConfig } from '@maocode/mcp/contracts'
import { titleProcess } from '@maocode/host'
import { Effect, Layer } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { withCliRuntime } from '../runtime.ts'
import { CliSettings } from '../settings.ts'

/** The MCP client and the tool catalog are a runtime built-in: the core profile serves them. */
const core = { capabilities: [] } as const

export interface ServeOptions {
  readonly expose: ReadonlyArray<string>
  readonly exclude: ReadonlyArray<string>
}

/**
 * `mao mcp serve`: the harness as an MCP server on stdin/stdout. Every capability boots (exposed tools may come from
 * any of them) and plugin files load as configured; stdout carries only MCP messages, diagnostics go to stderr.
 */
const serve = (options: ServeOptions) => {
  // The long-lived half of `mao mcp`: an editor's process list shows which server it started.
  titleProcess('mao mcp serve')
  return withCliRuntime(
    ({ kernel, runtime }) =>
      Effect.flatMap(
        Effect.promise(() => import('@maocode/mcp')),
        mcp =>
          Layer.launch(
            mcp.layerStdio({
              kernel,
              onBehalfOf: runtime.config.participant,
              ...(options.expose.length === 0 ? {} : { include: options.expose }),
              ...(options.exclude.length === 0 ? {} : { exclude: options.exclude }),
            }),
          ),
      ),
    { pluginLoad: 'config' },
  )
}

const pairs = (values: ReadonlyArray<string>, flag: string) =>
  Effect.forEach(values, value => {
    const match = /^([^=]+)=(.*)$/su.exec(value)
    return match?.[1] === undefined || match[2] === undefined
      ? Effect.fail(cliErrors.failure(`--${flag} ${value} is not KEY=VALUE`, `Write --${flag} NAME=value; use secret:ALIAS for credentials.`, 'invalid_value'))
      : Effect.succeed([match[1], match[2]] as const)
  }).pipe(Effect.map(entries => Object.fromEntries(entries)))

export interface AddOptions {
  readonly name: string
  readonly command: ReadonlyArray<string>
  readonly url: string | undefined
  readonly headers: ReadonlyArray<string>
  readonly env: ReadonlyArray<string>
  readonly subscribe: ReadonlyArray<string>
  readonly tools: ReadonlyArray<string>
  readonly replace: boolean
}

const transportOf = (options: AddOptions) =>
  Effect.gen(function* () {
    const [command, ...args] = options.command
    if ((command === undefined) === (options.url === undefined))
      return yield* cliErrors.failure(
        command === undefined ? 'name a command or a URL for the server' : 'pass either a command or --url, not both',
        'Run `mao mcp add <name> -- <command> [args…]` for a stdio server, or `mao mcp add <name> --url https://…/mcp` for HTTP.',
        'missing_required',
      )
    if (options.url !== undefined)
      return { _tag: 'Http' as const, url: options.url, ...(options.headers.length === 0 ? {} : { headers: yield* pairs(options.headers, 'header') }) }
    return {
      _tag: 'Stdio' as const,
      command: command ?? '',
      ...(args.length === 0 ? {} : { args }),
      ...(options.env.length === 0 ? {} : { env: yield* pairs(options.env, 'env') }),
    }
  })

/**
 * One server as a person reads it: its name and whether it works on the first line, then the fields that run long — a
 * local command, a URL, the error — under a label, wrapped to the terminal so a command longer than it breaks inside the
 * value column instead of spilling. The block is the vocabulary's `keyValues`, with the label column fixed so the values
 * start in one cell whether the target is a short path or a long URL.
 */
const statusLines = (
  status: {
    readonly name: string
    readonly state: string
    readonly target: string
    readonly operations: ReadonlyArray<string>
    readonly error: string | null
  },
  width: number,
): ReadonlyArray<string> => [
  `${status.name}  ${status.state}  ${status.operations.length} tools`,
  ...presentation.keyValues(
    [
      { key: 'target', value: status.target },
      { key: 'error', value: status.error },
    ],
    { width, indent: '  ', column: 7 },
  ),
  ...status.operations.map(operation => `  ${operation}`),
]

const add = (target: RemoteTarget, options: AddOptions) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const server: ServerConfig = {
        name: options.name,
        transport: yield* transportOf(options),
        ...(options.subscribe.length === 0 ? {} : { subscribe: options.subscribe }),
        ...(options.tools.length === 0 ? {} : { tools: options.tools }),
      }
      const status = yield* caller.invoke(mcpServersAdd, { server, replace: options.replace }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        status,
        Effect.gen(function* () {
          // A terminal that reports no columns (a pipe, or nothing measured one) gets the width every transcript is
          // read at, the same rule `mao status` follows.
          const settings = yield* CliSettings
          const width = settings.width === undefined || settings.width <= 0 ? 80 : settings.width
          for (const line of statusLines(status, width)) yield* out.line(line)
        }),
      )
    }),
  )

export const mcp = { serve, add }
