import { mcpServersAdd, type ServerConfig } from '@maocode/mcp/contracts'
import { titleProcess } from '@maocode/host'
import { Effect, Layer, Terminal } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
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

/** The label column both stacked fields share, so a value and its continuation lines line up. */
const LABEL = '  target  '
const ERROR_LABEL = '  error   '

/** A terminal too narrow to say is treated as the usual 80 columns, the width every transcript is read at. */
const widthOf = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  const columns = yield* terminal.columns.pipe(Effect.orElseSucceed(() => 0))
  return columns >= 40 ? columns : 80
})

/**
 * `text` wrapped to fit `width` columns under `label`, its continuation lines indented to the value column so a wrapped
 * command reads as one field. A word wider than the room (a long path or URL) breaks rather than spilling, and nothing
 * is ever truncated: every character the operation reported is printed.
 */
const wrap = (text: string, width: number, label: string): ReadonlyArray<string> => {
  const room = Math.max(width - label.length, 16)
  const lines: Array<string> = []
  let current = ''
  const flush = () => {
    if (current.length > 0) lines.push(`${lines.length === 0 ? label : ' '.repeat(label.length)}${current}`)
    current = ''
  }
  for (const word of text.split(/\s+/u).filter(part => part.length > 0)) {
    if (current.length === 0 && word.length <= room) {
      current = word
      continue
    }
    if (`${current} ${word}`.length <= room) {
      current = `${current} ${word}`
      continue
    }
    flush()
    let rest = word
    while (rest.length > room) {
      lines.push(`${lines.length === 0 ? label : ' '.repeat(label.length)}${rest.slice(0, room)}`)
      rest = rest.slice(room)
    }
    current = rest
  }
  flush()
  return lines
}

/**
 * One server as a person reads it: its name and whether it works on the first line, then the fields that run long — a
 * local command, a URL, the error — stacked under a label. The tab-joined row this replaced put all five on one line
 * with no header, so a local server whose command is longer than the terminal spilled across it and the reader had to
 * guess which field was which.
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
  ...wrap(status.target, width, LABEL),
  ...(status.error === null ? [] : wrap(status.error, width, ERROR_LABEL)),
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
          const width = yield* widthOf
          for (const line of statusLines(status, width)) yield* out.line(line)
        }),
      )
    }),
  )

export const mcp = { serve, add }
