import { McpConfig } from '@notrecode/mcp/settings'
import { Schema } from 'effect'
import type { NotrecodeConfig } from './config.ts'

/** The MCP endpoint path the server profile mounts, or `undefined` when the `mcp` built-in or its `http` endpoint is off. */
export const mcpEndpoint = (config: NotrecodeConfig): `/${string}` | undefined => {
  const entry = config.plugins.builtin['mcp']
  if (entry?.enabled === false) return undefined
  const decoded = Schema.decodeUnknownOption(McpConfig)(entry?.config ?? {})
  if (decoded._tag === 'None' || decoded.value.http?.enabled !== true) return undefined
  const path = decoded.value.http.path ?? '/mcp'
  return path.startsWith('/') ? `/${path.slice(1)}` : '/mcp'
}
