import { Schema } from 'effect'

/**
 * What a plugin is about, across the five Settings areas it is listed under (manifest `tags`): the Plugins page filters
 * by them. A closed list, so two plugins about the same thing carry the same word (VS Code's extension categories).
 */
export const PluginTag = Schema.Literals([
  'ui',
  'agents',
  'collaboration',
  'vcs',
  'remote',
  'observability',
  'security',
  'storage',
  'integrations',
  'experimental',
])
export type PluginTag = typeof PluginTag.Type

export const pluginTagTitles = {
  ui: 'UI',
  agents: 'Agents',
  collaboration: 'Collaboration',
  vcs: 'Version control',
  remote: 'Remote',
  observability: 'Observability',
  security: 'Security',
  storage: 'Storage',
  integrations: 'Integrations',
  experimental: 'Experimental',
} satisfies Record<PluginTag, string>
