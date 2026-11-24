import { mcpServersAdd, mcpServersList, mcpServersRefresh, mcpServersRemove, type ServerConfig } from '@maocode/mcp/contracts'
import { Effect, Layer } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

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
const serve = (options: ServeOptions) =>
  withCliRuntime(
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

const statusLine = (status: {
  readonly name: string
  readonly state: string
  readonly target: string
  readonly operations: ReadonlyArray<string>
  readonly error: string | null
}) => [status.name, status.state, `${status.operations.length} tools`, status.target, status.error ?? ''].join('\t')

const add = (options: AddOptions) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const server: ServerConfig = {
          name: options.name,
          transport: yield* transportOf(options),
          ...(options.subscribe.length === 0 ? {} : { subscribe: options.subscribe }),
          ...(options.tools.length === 0 ? {} : { tools: options.tools }),
        }
        const status = yield* kernel.invoke(mcpServersAdd, { server, replace: options.replace }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          status,
          Effect.gen(function* () {
            yield* out.line(statusLine(status))
            for (const operation of status.operations) yield* out.line(`  ${operation}`)
          }),
        )
      }),
    core,
  )

const list = withCliRuntime(
  ({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const servers = yield* kernel.invoke(mcpServersList, {}).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        servers,
        servers.length === 0
          ? out.line('no MCP servers; `mao mcp add <name> -- <command…>` or `--url <url>` adds one.')
          : Effect.forEach(servers, status => out.line(statusLine(status)), { discard: true }),
      )
    }),
  core,
)

const remove = (name: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel.invoke(mcpServersRemove, { name }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(result, out.line(`removed ${result.name}; \`mao mcp add\` adds it again`))
      }),
    core,
  )

const refresh = (name: string | undefined) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const servers = yield* kernel.invoke(mcpServersRefresh, name === undefined ? {} : { name }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          servers,
          Effect.forEach(servers, status => out.line(statusLine(status)), { discard: true }),
        )
      }),
    core,
  )

export const mcp = { serve, add, list, remove, refresh }
