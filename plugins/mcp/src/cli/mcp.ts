import { Caller, CliSettings, cliKernel, defineCliCommand, failure, Output, render } from '@maocode/cli-plugin'
import { presentation } from '@maocode/cli-plugin/presentation'
import { titleProcess } from '@maocode/host'
import type { KernelShape } from '@maocode/kernel'
import { Effect, Layer, Schema } from 'effect'
import { ToolCatalog } from '../catalog.ts'
import { mcpServersAdd, type ServerConfig, toolsIds } from '../contracts.ts'

const repeated = (description: string) => Schema.optionalKey(Schema.Array(Schema.String).annotate({ description }))

/**
 * The one `--expose` mistake a client cannot see: a pattern that selects nothing still starts a server, which answers and
 * serves a smaller catalog. Each distinct pattern is named once on stderr, before the first JSON-RPC message goes out, so
 * stdout stays the protocol. The ids compared come from every loaded unary operation, never the served selection: a
 * pattern whose ids `--exclude` removes is a deliberate choice, not a typo.
 */
const warnUnmatchedExposes = (kernel: KernelShape, patterns: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const out = yield* Output
    const loaded = (yield* kernel.invoke(toolsIds, { scope: 'all' })).operations
    for (const pattern of new Set(patterns))
      if (!loaded.some(id => ToolCatalog.matchesToolPattern(pattern, id)))
        yield* out.status(`warning: --expose ${pattern} matches no loaded tool; use mao ops list to check the id.`)
  })

/**
 * `mao mcp serve`: the harness as an MCP server on stdin/stdout. Every capability boots (exposed tools may come from any
 * of them) — the manifest row omits `capabilities` — and plugin files load as configured; stdout carries only MCP
 * messages, diagnostics go to stderr. The client spawned this process, so its calls run on this process's kernel.
 */
export const serve = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    expose: repeated('Also serve this operation id or prefix.*; plugins mark the rest.'),
    exclude: repeated('Never serve this operation id or prefix.*.'),
  }),
  prepare: () => Effect.succeed({ pluginLoad: 'config' as const, value: undefined }),
  run: ({ flags }) =>
    Effect.flatMap(cliKernel, services =>
      Effect.gen(function* () {
        // The long-lived half of `mao mcp`: an editor's process list shows which server it started.
        titleProcess('mao mcp serve')
        const expose = flags.expose ?? []
        if (expose.length > 0) yield* warnUnmatchedExposes(services.kernel, expose)
        const mcp = yield* Effect.promise(() => import('../index.ts'))
        return yield* Layer.launch(
          mcp.layerStdio({
            kernel: services.kernel,
            onBehalfOf: services.participant,
            ...(expose.length === 0 ? {} : { include: expose }),
            ...(flags.exclude === undefined || flags.exclude.length === 0 ? {} : { exclude: flags.exclude }),
          }),
        )
      }),
    ),
})

const pairs = (values: ReadonlyArray<string>, flag: string) =>
  Effect.forEach(values, value => {
    const match = /^([^=]+)=(.*)$/su.exec(value)
    return match?.[1] === undefined || match[2] === undefined
      ? Effect.fail(failure(`--${flag} ${value} is not KEY=VALUE`, `Write --${flag} NAME=value; use secret:ALIAS for credentials.`, 'invalid_value'))
      : Effect.succeed([match[1], match[2]] as const)
  }).pipe(Effect.map(entries => Object.fromEntries(entries)))

const addFlags = Schema.Struct({
  url: Schema.optionalKey(Schema.String.annotate({ description: 'Streamable HTTP endpoint instead of a command.' })),
  header: repeated('HTTP header NAME=value; secret:ALIAS for credentials.'),
  env: repeated('Environment variable NAME=value for the command; secret:ALIAS for credentials.'),
  subscribe: repeated('Resource URI to subscribe to; its updates become events.'),
  tool: repeated('Register only this tool. Default: every tool.'),
  replace: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Replace a server with the same name.' })),
})

const transportOf = (options: { readonly command: ReadonlyArray<string>; readonly flags: typeof addFlags.Type }) =>
  Effect.gen(function* () {
    const [command, ...args] = options.command
    const url = options.flags.url
    const headers = options.flags.header ?? []
    const env = options.flags.env ?? []
    if ((command === undefined) === (url === undefined))
      return yield* failure(
        command === undefined ? 'name a command or a URL for the server' : 'pass either a command or --url, not both',
        'Run `mao mcp add <name> -- <command> [args…]` for a stdio server, or `mao mcp add <name> --url https://…/mcp` for HTTP.',
        'missing_required',
      )
    if (url !== undefined) return { _tag: 'Http' as const, url, ...(headers.length === 0 ? {} : { headers: yield* pairs(headers, 'header') }) }
    return {
      _tag: 'Stdio' as const,
      command: command ?? '',
      ...(args.length === 0 ? {} : { args }),
      ...(env.length === 0 ? {} : { env: yield* pairs(env, 'env') }),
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

/** `mao mcp add`: register an MCP server whose tools become `mcp.<name>.<tool>` operations. */
export const add = defineCliCommand({
  args: Schema.Struct({
    name: Schema.String.annotate({ description: 'Server name: the <name> in mcp.<name>.<tool>.' }),
    command: Schema.optionalKey(Schema.Array(Schema.String).annotate({ description: 'After --: the stdio command and its arguments.' })),
  }),
  flags: addFlags,
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const server: ServerConfig = {
        name: args.name,
        transport: yield* transportOf({ command: args.command ?? [], flags }),
        ...(flags.subscribe === undefined || flags.subscribe.length === 0 ? {} : { subscribe: flags.subscribe }),
        ...(flags.tool === undefined || flags.tool.length === 0 ? {} : { tools: flags.tool }),
      }
      const status = yield* caller.invoke(mcpServersAdd, { server, replace: flags.replace ?? false })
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
})
