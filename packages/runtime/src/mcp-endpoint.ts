import { ToolSurface } from '@notrecode/mcp/contracts'
import { Schema } from 'effect'
import type { NotrecodeConfig } from './config.ts'

export const McpConfig = Schema.Struct({
  connectTimeoutSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))),
  retainEvents: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))),
  /** Mark the harness's own reads, `threads.create`, `messages.send` and the live lists as exposed tools and resources. */
  defaultExposures: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Mark the harness's own reads, `threads.create`, `messages.send` and the live lists as exposed tools and resources.",
  }),
  /** MCP callers' writes: `ask` (default) asks before every mutation unless `approvals.mode` is `full-access`; `guards` leaves it to the other guards. */
  callerWrites: Schema.optionalKey(Schema.Literals(['ask', 'guards'])).annotate({
    description:
      "MCP callers' writes: `ask` (default) asks before every mutation unless `approvals.mode` is `full-access`; `guards` leaves it to the other guards.",
  }),
  /** How MCP clients see the tools: `auto` (default) lists a core plus tools.search/describe/call past 40 tools or ~10k tokens; `flatClients` (default `claude-code`, `notrecode`) always get every tool. */
  surface: Schema.optionalKey(ToolSurface).annotate({
    description:
      'How MCP clients see the tools: `auto` (default) lists a core plus tools.search/describe/call past 40 tools or ~10k tokens; `flatClients` (default `claude-code`, `notrecode`) always get every tool.',
  }),
  /** The Streamable HTTP MCP endpoint on the server profile, authenticated by `server.tokens`. Off by default. */
  http: Schema.optionalKey(Schema.Struct({ enabled: Schema.Boolean, path: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\/[\w/-]*$/))) })).annotate(
    { description: 'The Streamable HTTP MCP endpoint on the server profile, authenticated by `server.tokens`. Off by default.' },
  ),
})

/** The MCP endpoint path the server profile mounts, or `undefined` when the `mcp` built-in or its `http` endpoint is off. */
export const mcpEndpoint = (config: NotrecodeConfig): `/${string}` | undefined => {
  const entry = config.plugins.builtin['mcp']
  if (entry?.enabled === false) return undefined
  const decoded = Schema.decodeUnknownOption(McpConfig)(entry?.config ?? {})
  if (decoded._tag === 'None' || decoded.value.http?.enabled !== true) return undefined
  const path = decoded.value.http.path ?? '/mcp'
  return path.startsWith('/') ? `/${path.slice(1)}` : '/mcp'
}
