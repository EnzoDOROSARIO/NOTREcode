import { type AnyOperation, type Contribution, contribute, defineOperation, KernelHandle, type KernelHandleShape } from '@maocode/kernel'
import { Secrets } from '@maocode/runtime-contracts/secrets'
import { Cause, type Duration, Effect, Exit, Option, Queue, Redacted, Schema, Scope } from 'effect'
import { McpClient, McpProtocol, type McpSchema } from 'effect/ai'
import { FetchHttpClient } from 'effect/http'
import { ChildProcess } from 'effect/process'
import { McpToolFailed, type ServerConfig, type ServerStatus } from './contracts.ts'
import type { EventHub } from './events.ts'
import { versionOf } from './version.ts'
import { stdioTransport } from './stdio-transport.ts'

/** One MCP tool, registered as a kernel operation for one generation. */
interface ToolBinding {
  readonly operation: AnyOperation
  readonly contribution: Contribution
}

interface Live {
  readonly client: McpClient.McpClient
  tools: ReadonlyArray<McpSchema.Tool>
  alive: boolean
  error: string | null
}

/** A connection shared by every generation that loads its server, closed when the last one lets go (make-before-break). */
interface Entry {
  readonly key: string
  readonly name: string
  readonly scope: Scope.Closeable
  readonly live: Live
  refs: number
}

export interface Lease {
  readonly status: ServerStatus
  readonly bindings: ReadonlyArray<ToolBinding>
}

const ToolOutput = Schema.Struct({
  /** The text blocks joined by blank lines: what a model reads. */
  text: Schema.String,
  content: Schema.Array(Schema.Json),
  structured: Schema.NullOr(Schema.Json),
})

const toJson = Schema.decodeUnknownOption(Schema.Json)

/** MCP tool names allow `A-Za-z0-9_-.`; anything else becomes `_` so the operation id stays a plain dotted path. */
const toolSegment = (name: string) => name.replace(/[^A-Za-z0-9_.-]/g, '_')

export const toolOperationId = (server: string, tool: string) => `mcp.${server}.${toolSegment(tool)}`

/** The remote JSON Schema, kept for `ops describe`, `tools.list` and agents; the server validates arguments itself. */
const remoteInput = (inputSchema: McpSchema.Tool['inputSchema']) => {
  const document = Option.getOrElse(toJson(inputSchema), () => ({ type: 'object' }))
  return Schema.Record(Schema.String, Schema.Json).check(Schema.makeFilter(() => true, { toJsonSchema: () => ({ ...Object(document) }) }))
}

const textOf = (content: ReadonlyArray<McpSchema.ContentBlock>) => content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n\n')

const contentJson = (content: ReadonlyArray<McpSchema.ContentBlock>) => content.flatMap(block => Option.toArray(toJson(block)))

const bindTool = (options: { readonly server: string; readonly tool: McpSchema.Tool; readonly live: Live }): ToolBinding => {
  const tool = options.tool
  const readOnly = tool.annotations?.readOnlyHint === true
  const summary = tool.description ?? tool.title ?? tool.name
  const operation = defineOperation({
    id: toolOperationId(options.server, tool.name),
    kind: readOnly ? 'query' : 'mutation',
    version: versionOf([JSON.stringify(tool.inputSchema), summary]),
    description: `${summary} (MCP tool \`${tool.name}\` on server \`${options.server}\`${readOnly ? '' : '; runs only when the user asked'})`,
    input: remoteInput(tool.inputSchema),
    output: ToolOutput,
    error: McpToolFailed,
  })
  const failed = (message: string, content: ReadonlyArray<McpSchema.ContentBlock> = []) =>
    new McpToolFailed({ server: options.server, tool: tool.name, message, content: contentJson(content) })
  const call = (input: Readonly<Record<string, Schema.Json>>) =>
    Effect.gen(function* () {
      if (!options.live.alive)
        return yield* failed(`the MCP server ${options.server} is disconnected (${options.live.error ?? 'closed'}); run mcp.servers.refresh to reconnect it`)
      // The current descriptor: a list change may have updated it since this operation was registered.
      const current = options.live.tools.find(each => each.name === tool.name) ?? tool
      const result = yield* options.live.client
        .callTool({ tool: current, arguments: input })
        .pipe(Effect.mapError(error => failed(`${error.message}; check the server with mcp.servers.list, or run mcp.servers.refresh`)))
      if (result.isError === true) return yield* failed(textOf(result.content) || 'the tool reported an error', result.content)
      return {
        text: textOf(result.content),
        content: contentJson(result.content),
        structured: result.structuredContent === undefined ? null : Option.getOrNull(toJson(result.structuredContent)),
      }
    }).pipe(Effect.withSpan('mcp tool call', { attributes: { server: options.server, tool: tool.name } }))
  return {
    operation,
    contribution: contribute(operation).impl({ name: `tool-${operation.id}`, run: call }),
  }
}

const isSecretRef = (value: string) => value.startsWith('secret:')

const resolveValues = (values: Readonly<Record<string, string>> | undefined) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets
    const entries = yield* Effect.forEach(Object.entries(values ?? {}), ([key, value]) =>
      isSecretRef(value) ? Effect.map(secrets.resolve(value), resolved => [key, resolved] as const) : Effect.succeed([key, Redacted.make(value)] as const),
    )
    return Object.fromEntries(entries)
  })

const targetOf = (config: ServerConfig) =>
  config.transport._tag === 'Stdio' ? [config.transport.command, ...(config.transport.args ?? [])].join(' ') : config.transport.url

const transportName = (config: ServerConfig) => (config.transport._tag === 'Stdio' ? 'stdio' : 'http')

const messageOf = (cause: unknown) => (typeof cause === 'object' && cause !== null && 'message' in cause ? String(cause.message) : String(cause))

export interface PoolOptions {
  readonly events: EventHub
  readonly connectTimeout: Duration.Input
}

/**
 * Connections to configured MCP servers. They outlive plugin generations: each generation's setup leases the ones it
 * loads, and a connection closes only when no generation holds it, so a refresh never restarts a server process.
 */
export const makeConnectionPool = (options: PoolOptions) => {
  const entries = new Map<string, Entry>()
  const failures = new Map<string, string>()

  const publish = (server: string, type: string, params: Readonly<Record<string, unknown>> | undefined) => {
    const uri = params?.['uri']
    return options.events.publish({
      source: `mcp:${server}`,
      type,
      subject: typeof uri === 'string' ? uri : undefined,
      data: params === undefined ? undefined : Option.getOrUndefined(toJson(params)),
    })
  }

  /** Re-lists tools on `tools/list_changed` and asks the kernel to re-register them; every notification becomes an event. */
  const watchNotifications = (name: string, live: Live, notifications: Queue.Dequeue<McpSchema.JsonRpcNotification>, handle: KernelHandleShape) =>
    Queue.take(notifications).pipe(
      Effect.flatMap(notification =>
        Effect.gen(function* () {
          if (notification.method === 'notifications/tools/list_changed') {
            const tools = yield* live.client.listTools().pipe(Effect.option)
            if (Option.isSome(tools)) live.tools = tools.value
            yield* publish(name, notification.method, notification.params)
            const kernel = yield* handle.ready
            yield* kernel
              .refresh()
              .pipe(
                Effect.catchTag('GenerationRejected', error =>
                  Effect.logWarning(
                    `MCP server ${name} changed its tools, but the new generation was rejected; run mcp.servers.refresh after fixing it`,
                    error,
                  ),
                ),
              )
            return
          }
          yield* publish(name, notification.method, notification.params)
        }),
      ),
      Effect.forever,
    )

  const connect = (config: ServerConfig, handle: KernelHandleShape, scope: Scope.Scope) =>
    Effect.gen(function* () {
      const transport = config.transport
      const identity = { name: 'maocode', version: '0.0.0', timeout: options.connectTimeout }
      if (transport._tag === 'Stdio') {
        const env = yield* resolveValues(transport.env)
        const command = ChildProcess.make(transport.command, [...(transport.args ?? [])], {
          ...(transport.cwd === undefined ? {} : { cwd: transport.cwd }),
          env,
          extendEnv: true,
        })
        const stdio = yield* stdioTransport({ command, protocol: McpProtocol.v2025_11_25 })
        const client = yield* McpClient.make(identity).pipe(Effect.provideService(McpClient.Transport, stdio.transport))
        const live: Live = { client, tools: yield* client.listTools(), alive: true, error: null }
        yield* Effect.forEach(config.subscribe ?? [], uri =>
          stdio
            .request('resources/subscribe', { uri })
            .pipe(
              Effect.tap(response =>
                'error' in response ? Effect.logWarning(`MCP server ${config.name} refused to subscribe to ${uri}: ${response.error.message}`) : Effect.void,
              ),
            ),
        )
        yield* watchNotifications(config.name, live, stdio.notifications, handle).pipe(
          Effect.onExit(() =>
            Effect.sync(() => {
              live.alive = false
            }),
          ),
          Effect.forkScoped,
        )
        return live
      }
      const headers = yield* resolveValues(transport.headers)
      const http = yield* McpClient.http({
        url: transport.url,
        protocol: McpProtocol.v2025_11_25,
        headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, Redacted.value(value)])),
      })
      const client = yield* McpClient.make(identity).pipe(Effect.provideService(McpClient.Transport, http))
      return { client, tools: yield* client.listTools(), alive: true, error: null } satisfies Live
    }).pipe(Effect.provide(FetchHttpClient.layer), Scope.provide(scope), Effect.withSpan('mcp server connect', { attributes: { server: config.name } }))

  const release = (entry: Entry) =>
    Effect.suspend(() => {
      entry.refs--
      if (entry.refs > 0) return Effect.void
      if (entries.get(entry.key) === entry) entries.delete(entry.key)
      return Scope.close(entry.scope, Exit.void)
    })

  const statusOf = (config: ServerConfig, entry: Entry | undefined, bindings: ReadonlyArray<ToolBinding>): ServerStatus => ({
    name: config.name,
    transport: transportName(config),
    target: targetOf(config),
    state: entry === undefined ? 'failed' : entry.live.alive ? 'connected' : 'disconnected',
    error: entry === undefined ? (failures.get(config.name) ?? 'not connected') : entry.live.error,
    operations: bindings.map(binding => binding.operation.id),
    serverInfo: entry?.live.client.serverInfo === undefined ? null : { name: entry.live.client.serverInfo.name, version: entry.live.client.serverInfo.version },
  })

  /** Leases `config`'s connection for the calling generation's scope; a server that cannot connect is reported, not fatal. */
  const lease = (config: ServerConfig) =>
    Effect.gen(function* () {
      const handle = yield* KernelHandle
      const key = `${config.name}\n${JSON.stringify(config)}`
      let entry = entries.get(key)
      if (entry === undefined) {
        const scope = yield* Scope.make()
        const exit = yield* Effect.exit(connect(config, handle, scope).pipe(Effect.timeout(options.connectTimeout)))
        if (Exit.isFailure(exit)) {
          yield* Scope.close(scope, Exit.void)
          failures.set(config.name, `${messageOf(Cause.squash(exit.cause))}; check the command, URL and secrets, then run mcp.servers.refresh`)
          return { status: statusOf(config, undefined, []), bindings: [] } satisfies Lease
        }
        failures.delete(config.name)
        entry = { key, name: config.name, scope, live: exit.value, refs: 0 }
        entries.set(key, entry)
      }
      // oxlint-disable-next-line antislop/no-passthrough-variable -- `entry` is reassigned above; the finalizer and bindings need the narrowed value
      const held = entry
      held.refs++
      yield* Effect.addFinalizer(() => release(held))
      const wanted = config.tools === undefined ? undefined : new Set(config.tools)
      const seen = new Set<string>()
      const bindings = held.live.tools
        .filter(tool => wanted === undefined || wanted.has(tool.name))
        .filter(tool => {
          const id = toolOperationId(config.name, tool.name)
          if (seen.has(id)) return false
          seen.add(id)
          return true
        })
        .map(tool => bindTool({ server: config.name, tool, live: held.live }))
      return { status: statusOf(config, held, bindings), bindings } satisfies Lease
    })

  /** The next lease of `name` (every server when omitted) opens a new connection; current holders keep theirs until they let go. */
  const invalidate = (name: string | undefined) =>
    Effect.sync(() => {
      for (const [key, entry] of entries) if (name === undefined || entry.name === name) entries.delete(key)
    })

  return { lease, invalidate }
}

export type ConnectionPool = ReturnType<typeof makeConnectionPool>
