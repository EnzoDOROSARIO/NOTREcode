import { WebToolsConfig } from './config.ts'

/**
 * Web search and fetch (`web.fetch`, `web.search`, `web.providers`). On by default: nothing touches the network until a
 * call, and search answers without a key through free indexes for web, papers, code and models.
 */
export const webToolsBuiltin = {
  id: 'web-tools',
  description:
    'Web fetch (URL to readable markdown, SSRF-guarded, cached by ETag) and web search: free indexes for web, papers, code and models with no key, plus keyed providers (Brave, Tavily, Exa, SearXNG, DuckDuckGo).',
  enabledByDefault: true,
  config: WebToolsConfig,
  manifest: {
    tags: ['agents', 'integrations'] as const,
    area: 'models' as const,
    name: 'Web search and fetch',
    capabilities: {
      operations: ['web.*'],
      permissions: ['net', 'secrets'] as const,
      access: { net: true, secrets: ['BRAVE', 'TAVILY', 'EXA'] },
    },
  },
  // Imported lazily: a boot evaluates neither the HTML parser nor the providers until the entry is enabled.
  load: async (config: WebToolsConfig) => {
    const { nodeWebToolsPlugin } = await import('./node.ts')
    return [await nodeWebToolsPlugin(config)]
  },
}
