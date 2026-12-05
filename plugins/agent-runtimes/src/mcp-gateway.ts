import type { McpGatewayServer } from '@maocode/agent-runtime-contracts'
import { Context } from 'effect'

/**
 * The MCP server each local CLI turn is handed (t3code's MCP gateway): absent by default, so a runtime nobody configured
 * passes its CLI nothing; the built-in registry provides it from the installation home.
 */
export const McpGateway = Context.Reference<McpGatewayServer | undefined>('@maocode/agent-runtimes/McpGateway', { defaultValue: () => undefined })

/**
 * `mao mcp serve` against `home`, serving what a native agent's default catalog holds: the exposed operations and every
 * configured server's `mcp.<server>.<tool>`, without the server and approval administration.
 */
export const mcpGatewayFor = (options: { readonly home: string }): McpGatewayServer => ({
  name: 'maocode',
  command: 'mao',
  args: ['mcp', 'serve', '--expose', 'mcp.*', '--exclude', 'mcp.servers.*', '--exclude', 'mcp.approvals.*'],
  env: { MAOCODE_HOME: options.home },
})
