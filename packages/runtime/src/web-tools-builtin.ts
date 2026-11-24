import { definePlugin } from '@maocode/kernel'
import { WebToolsConfig } from '@maocode/web-tools/config'
import { Effect } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { PluginControl } from './plugin-control.ts'
import { Secrets } from './secrets.ts'

/**
 * Web search and fetch (`web.fetch`, `web.search`, `web.providers`). On by default: nothing touches the network until a
 * call, and search answers with a setup hint until a provider is configured. Provider keys are `secret:` references
 * resolved here, server-side; host names go through the platform resolver for the address guard.
 */
export const webToolsBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'web-tools',
    description:
      'Web fetch (URL to readable markdown, SSRF-guarded, cached by ETag) and web search over pluggable providers (Brave, Tavily, Exa, SearXNG, DuckDuckGo).',
    enabledByDefault: true,
    config: WebToolsConfig,
    manifest: {
      name: 'Web search and fetch',
      capabilities: { operations: ['web.*'], permissions: ['net', 'secrets'], access: { net: true, secrets: ['BRAVE', 'TAVILY', 'EXA'] } },
    },
    // Imported lazily: a boot evaluates neither the HTML parser nor the providers until the entry is enabled.
    load: async config => {
      const [{ webToolsPlugin }, NodeDns] = await Promise.all([import('@maocode/web-tools'), import('@effect/platform-node/NodeDns')])
      const declared = webToolsPlugin({ config })
      return [
        definePlugin({
          id: 'web-tools',
          version: '0.1.0',
          operations: declared.operations ?? [],
          setup: Effect.gen(function* () {
            const secrets = yield* Secrets
            const active = yield* (yield* PluginControl).active
            return yield* webToolsPlugin({
              config,
              dns: NodeDns.layer,
              resolveSecret: ref => secrets.resolve(ref),
              // `tools.exposed` belongs to the mcp built-in; marking without it would target an operation this generation lacks.
              expose: active.builtin.includes('mcp'),
            }).setup
          }),
        }),
      ]
    },
  })
