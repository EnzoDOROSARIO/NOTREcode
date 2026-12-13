import type { Types } from 'effect'
import type { McpPluginOptions } from './plugin.ts'
import { McpConfig } from './settings.ts'

/**
 * The `mcp` built-in entry, as data (the runtime builds the registry entry from it, `distribution-entries.ts`). Imported
 * lazily: its MCP client and server modules load only when a server is configured or `notre mcp` runs.
 */
export const mcpBuiltin = {
  id: 'mcp',
  description: 'Tool exposure (tools.list), MCP servers as mcp.<server>.<tool> operations (mcp.servers.*), events.watch, and the MCP endpoint.',
  enabledByDefault: true,
  config: McpConfig,
  manifest: {
    tags: ['integrations', 'agents'] as const,
    area: 'models' as const,
    hosts: ['mcp'] as const,
    capabilities: { operations: ['mcp.*', 'tools.*', 'events.*'] },
  },
  load: async (config: McpConfig) => {
    const options: Types.Mutable<McpPluginOptions> = {}
    if (config.connectTimeoutSeconds !== undefined) options.connectTimeout = `${config.connectTimeoutSeconds} seconds`
    if (config.retainEvents !== undefined) options.retainEvents = config.retainEvents
    if (config.defaultExposures !== undefined) options.defaultExposures = config.defaultExposures
    if (config.callerWrites !== undefined) options.callerWrites = config.callerWrites
    if (config.surface !== undefined) options.surfaces = { mcp: config.surface }

    return [(await import('./plugin.ts')).mcpPlugin(options)]
  },
}
