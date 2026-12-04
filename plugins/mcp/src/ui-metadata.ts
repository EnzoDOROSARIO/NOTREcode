import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Settings › MCP servers: the servers that give agents tools, configured where tools are chosen. Listed while mcp is on. */
export const mcpServersSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'mcp',
  id: 'mcp-servers',
  title: 'MCP servers',
  group: 'harness',
  category: 'models',
  icon: 'settings',
  keywords: 'mcp servers tools refresh remove',
  description: 'MCP servers that give agents tools.',
  rank: 14,
  source: { _tag: 'Island', module: '@maocode/mcp/ui/servers' },
} satisfies UiContribution
