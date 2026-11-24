import { contribute, defineOperation } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { CliNaming } from './cli-naming.ts'
import { RenderSpec } from './render.ts'

/** Where a field's candidate values come from: the `id` (or `name`) of each row of an exposed list operation's output. */
export const CompletionSource = Schema.Struct({ list: Schema.NonEmptyString, rows: Schema.optionalKey(Schema.String) })

/** An operation a plugin offers as a tool to other plugins, agents and MCP callers. */
export const ToolExposure = Schema.TaggedStruct('Tool', {
  operation: Schema.NonEmptyString,
  /** A query is read-only by default; set it for a mutation that changes nothing. */
  readOnly: Schema.optionalKey(Schema.Boolean),
  /** Destroys or overwrites state: MCP clients show it with a warning. */
  destructive: Schema.optionalKey(Schema.Boolean),
  title: Schema.optionalKey(Schema.String),
  /** How the CLI, the TUI and the web palette show the result as text (`render.ts`); omitted is pretty JSON. */
  render: Schema.optionalKey(RenderSpec),
  /** The command-line spelling of the generated `mao` command; without it the path is the id and flags are the fields. */
  cli: Schema.optionalKey(CliNaming),
  /** Input field → the exposed list whose rows complete it, and the dotted path to those rows (`backlog.list`, `columns`). */
  complete: Schema.optionalKey(Schema.Record(Schema.String, CompletionSource)),
})
export type ToolExposure = typeof ToolExposure.Type

/**
 * An operation deliberately not offered as a tool, with the reason: a plugin-to-plugin seam, a boot step, an agent-only
 * tool. `tools.list` ignores it; `pnpm run audit` counts an operation that is neither exposed nor internal as unclassified.
 */
export const InternalExposure = Schema.TaggedStruct('Internal', {
  operation: Schema.NonEmptyString,
  reason: Schema.NonEmptyString,
})
export type InternalExposure = typeof InternalExposure.Type

/** Live state as an MCP resource: `read` answers `resources/read`; each element of `watch` sends `resources/updated`. */
export const ResourceExposure = Schema.TaggedStruct('Resource', {
  uri: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.optionalKey(Schema.String),
  read: Schema.NonEmptyString,
  readInput: Schema.optionalKey(Schema.Json),
  watch: Schema.optionalKey(Schema.NonEmptyString),
  watchInput: Schema.optionalKey(Schema.Json),
})
export type ResourceExposure = typeof ResourceExposure.Type

export const Exposure = Schema.Union([ToolExposure, ResourceExposure, InternalExposure])
export type Exposure = typeof Exposure.Type

export const toolsExposed = defineOperation({
  id: 'tools.exposed',
  kind: 'query',
  description:
    'What plugins mark as exposed: operations offered as tools and live state offered as resources. Plugins add entries with `exposeTools` (a finalize contribution); `tools.list` resolves them against the registry.',
  input: Schema.Struct({}),
  output: Schema.Array(Exposure),
})

export const ToolDescriptor = Schema.Struct({
  /** The operation id; also the MCP tool name (MCP allows letters, digits, `_`, `-` and `.`). */
  operation: Schema.String,
  kind: Schema.Literals(['query', 'mutation']),
  title: Schema.optionalKey(Schema.String),
  description: Schema.String,
  readOnly: Schema.Boolean,
  destructive: Schema.Boolean,
  /** JSON Schema 2020-12 of the encoded input, the same document `mao ops describe <id>` prints as `input`. */
  inputSchema: Schema.Json,
  outputSchema: Schema.Json,
  render: Schema.optionalKey(RenderSpec),
  cli: Schema.optionalKey(CliNaming),
  complete: Schema.optionalKey(Schema.Record(Schema.String, CompletionSource)),
})
export type ToolDescriptor = typeof ToolDescriptor.Type

export const ResourceDescriptor = Schema.Struct({
  uri: Schema.String,
  name: Schema.String,
  description: Schema.String,
  read: Schema.String,
  readInput: Schema.Json,
  watch: Schema.NullOr(Schema.String),
  watchInput: Schema.Json,
})
export type ResourceDescriptor = typeof ResourceDescriptor.Type

export const ToolsListInput = Schema.Struct({
  /** Only these operation ids. */
  operations: Schema.optionalKey(Schema.Array(Schema.String)),
  /** `exposed` (default): what plugins marked plus `include`; `all`: every unary operation in the registry. */
  scope: Schema.optionalKey(Schema.Literals(['exposed', 'all'])),
  /** Extra operation ids or `prefix.*` patterns to expose on top of the marked ones. */
  include: Schema.optionalKey(Schema.Array(Schema.String)),
  exclude: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type ToolsListInput = typeof ToolsListInput.Type

export const toolsList = defineOperation({
  id: 'tools.list',
  kind: 'query',
  description:
    'Exposed operations as tools with the JSON Schema of their input and output, and exposed resources. Agents and the MCP server derive their tool lists from it.',
  input: ToolsListInput,
  output: Schema.Struct({ tools: Schema.Array(ToolDescriptor), resources: Schema.Array(ResourceDescriptor) }),
})

export const ToolMatch = Schema.Struct({
  operation: Schema.String,
  kind: Schema.Literals(['query', 'mutation']),
  /** The first sentence of the description, at most 160 characters. */
  description: Schema.String,
})
export type ToolMatch = typeof ToolMatch.Type

export const ToolsSearchInput = Schema.Struct({
  ...ToolsListInput.fields,
  /** Words describing the capability (BM25 over ids and descriptions), `/regex/`, or `select:id,id` for exact ids. */
  query: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
})
export type ToolsSearchInput = typeof ToolsSearchInput.Type

export const toolsSearch = defineOperation({
  id: 'tools.search',
  kind: 'query',
  description:
    'Finds tools by what they do: words (ranked over tool ids and descriptions), `/regex/`, or `select:id,id`. Returns ids and short descriptions, best first; an agent that searches gets the full schemas of the matches on its next step and can call them. Use it before saying a capability is missing.',
  input: ToolsSearchInput,
  output: Schema.Struct({ tools: Schema.Array(ToolMatch), searched: Schema.Int }),
})

/** A header value or environment variable: literal text, or `secret:ALIAS` resolved on the server when connecting. */
const ConfigValue = Schema.String

export const StdioServer = Schema.TaggedStruct('Stdio', {
  command: Schema.NonEmptyString,
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(Schema.Record(Schema.String, ConfigValue)),
  cwd: Schema.optionalKey(Schema.String),
})

export const HttpServer = Schema.TaggedStruct('Http', {
  url: Schema.NonEmptyString,
  headers: Schema.optionalKey(Schema.Record(Schema.String, ConfigValue)),
})

export const ServerTransport = Schema.Union([StdioServer, HttpServer])
export type ServerTransport = typeof ServerTransport.Type

export const ServerName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,31}$/))

export const ServerConfig = Schema.Struct({
  name: ServerName,
  transport: ServerTransport,
  /** Resource URIs to subscribe to after connecting; their `resources/updated` notifications become events. */
  subscribe: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Tool names to register; omitted registers every tool the server lists. */
  tools: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type ServerConfig = typeof ServerConfig.Type

export const ServerStatus = Schema.Struct({
  name: Schema.String,
  transport: Schema.Literals(['stdio', 'http']),
  /** The command (stdio) or URL (http); never header or environment values. */
  target: Schema.String,
  state: Schema.Literals(['connected', 'failed', 'disconnected']),
  error: Schema.NullOr(Schema.String),
  /** Operation ids registered for this server's tools. */
  operations: Schema.Array(Schema.String),
  serverInfo: Schema.NullOr(Schema.Struct({ name: Schema.String, version: Schema.String })),
})
export type ServerStatus = typeof ServerStatus.Type

export class McpServerNotFound extends Schema.TaggedError<McpServerNotFound>()('McpServerNotFound', {
  name: Schema.String,
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('List the configured servers with mcp.servers.list, or add this one with mcp.servers.add.')),
  ),
}) {}

export class McpServerConflict extends Schema.TaggedError<McpServerConflict>()('McpServerConflict', {
  name: Schema.String,
  message: Schema.String,
  hint: Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed('Pick another name, or remove the existing server first with mcp.servers.remove.'))),
}) {}

export class McpStorageFailure extends Schema.TaggedError<McpStorageFailure>()('McpStorageFailure', {
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed('Check that the SQLite database under MAOCODE_HOME is writable and not locked by another process, then retry.'),
    ),
  ),
}) {}

export class McpToolFailed extends Schema.TaggedError<McpToolFailed>()('McpToolFailed', {
  server: Schema.String,
  tool: Schema.String,
  message: Schema.String,
  /** The tool's content blocks (text, images) when the server reported the error as a result. */
  content: Schema.Array(Schema.Json),
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(
      Effect.succeed("Read `content` for the server's explanation; fix the arguments or the server's configuration, then call the tool again."),
    ),
  ),
}) {}

export const ServersError = Schema.Union([McpServerNotFound, McpServerConflict, McpStorageFailure])

export const mcpServersAdd = defineOperation({
  id: 'mcp.servers.add',
  kind: 'mutation',
  description:
    'Register an MCP server (stdio command or HTTP URL) and expose its tools as `mcp.<name>.<tool>` operations. Header and environment values may be `secret:ALIAS`. Runs only when the user asked; `mcp.servers.remove` reverses it.',
  input: Schema.Struct({ server: ServerConfig, replace: Schema.optionalKey(Schema.Boolean) }),
  output: ServerStatus,
  error: ServersError,
})

export const mcpServersList = defineOperation({
  id: 'mcp.servers.list',
  kind: 'query',
  description: 'Configured MCP servers: connection state, the operations their tools registered, and the last connection error.',
  input: Schema.Struct({}),
  output: Schema.Array(ServerStatus),
  error: ServersError,
})

export const mcpServersRemove = defineOperation({
  id: 'mcp.servers.remove',
  kind: 'mutation',
  description:
    "Remove an MCP server: disconnects it and unregisters its tools' operations. Runs only when the user asked: needs an explicit `confirm: true`; add it again to undo.",
  input: Schema.Struct({ name: Schema.String, confirm: Schema.Literal(true) }),
  output: Schema.Struct({ name: Schema.String, removed: Schema.Boolean }),
  error: ServersError,
})

export const ServerConfigReport = Schema.Struct({
  /** The stored configuration with every credential-looking literal (by name or shape) replaced by a `secret:<KEY>` reference. */
  server: ServerConfig,
  /** `<header or env name>` values that were literals and are shown as references instead. */
  redacted: Schema.Array(Schema.String),
})
export type ServerConfigReport = typeof ServerConfigReport.Type

export const mcpServersConfig = defineOperation({
  id: 'mcp.servers.config',
  kind: 'query',
  description:
    'The stored configuration of MCP servers (all, or `name`): transport, command or URL, arguments, tool filter. A header or environment value that looks like a credential (its name, or a token shape) is only ever shown as a `secret:ALIAS` reference: a literal one becomes `secret:<KEY>` and is listed in `redacted`, so the result is safe to export or share.',
  input: Schema.Struct({ name: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(ServerConfigReport),
  error: ServersError,
})

export const mcpServersRefresh = defineOperation({
  id: 'mcp.servers.refresh',
  kind: 'mutation',
  description: "Reconnect failed MCP servers and list every server's tools again, re-registering their operations. Runs only when the user asked.",
  input: Schema.Struct({ name: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(ServerStatus),
  error: ServersError,
})

/** Something happened that automations may react to. MCP notifications are one source; any plugin may publish. */
export const HarnessEvent = Schema.Struct({
  /** Monotonic per process; pass it back as `after` to resume. */
  seq: Schema.Int,
  at: Schema.Int,
  /** `mcp:<server>` for MCP notifications, else the publisher's choice (`plugin:<id>`). */
  source: Schema.String,
  /** The MCP method for notifications (`notifications/tools/list_changed`, `notifications/resources/updated`, …). */
  type: Schema.String,
  /** What changed: a resource URI, a thread id, … */
  subject: Schema.NullOr(Schema.String),
  data: Schema.NullOr(Schema.Json),
})
export type HarnessEvent = typeof HarnessEvent.Type

export const EventFilter = Schema.Struct({
  /** Exact sources, or `prefix:*` (`mcp:*`). */
  sources: Schema.optionalKey(Schema.Array(Schema.String)),
  types: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Replay retained events with a larger `seq` first. */
  after: Schema.optionalKey(Schema.Int),
})
export type EventFilter = typeof EventFilter.Type

export const eventsWatch = defineOperation({
  id: 'events.watch',
  kind: 'subscription',
  description:
    'Live events (MCP server notifications and anything plugins publish), filtered by source and type. Automations bind triggers to it; pass the last `seq` as `after` to resume.',
  input: EventFilter,
  output: HarnessEvent,
  onGenerationChange: 'restart',
  resume: { cursor: event => String(event.seq), from: (input, cursor) => ({ ...input, after: Number(cursor) }) },
})

export const eventsRecent = defineOperation({
  id: 'events.recent',
  kind: 'query',
  description: 'The most recent retained events, oldest first, filtered like `events.watch`.',
  input: Schema.Struct({ ...EventFilter.fields, limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))) }),
  output: Schema.Array(HarnessEvent),
})

export const eventsPublish = defineOperation({
  id: 'events.publish',
  kind: 'mutation',
  description: 'Publish an event to `events.watch` subscribers (automations, MCP resource subscribers). Runs only when the user or a plugin asked.',
  input: Schema.Struct({
    source: Schema.NonEmptyString,
    type: Schema.NonEmptyString,
    subject: Schema.optionalKey(Schema.String),
    data: Schema.optionalKey(Schema.Json),
  }),
  output: HarnessEvent,
})

export const operations = [
  toolsExposed,
  toolsList,
  toolsSearch,
  mcpServersAdd,
  mcpServersList,
  mcpServersRemove,
  mcpServersRefresh,
  mcpServersConfig,
  eventsWatch,
  eventsRecent,
  eventsPublish,
] as const

/**
 * The exposure convention: a plugin marks what it offers by returning this contribution from its setup. Entries naming
 * operations that are not loaded are ignored by `tools.list`, so a plugin may mark optional operations.
 */
export const exposeTools = (options: { readonly name: string; readonly entries: ReadonlyArray<Exposure> }) =>
  contribute(toolsExposed).finalize({ name: `expose-${options.name}`, map: exposed => Effect.succeed([...exposed, ...options.entries]) })
