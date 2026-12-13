import { definePlugin } from '@notrecode/kernel/plugin'
import { WebToolsConfig } from '@notrecode/web-tools/config'
import { Effect } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { nodeDns } from './lazy-dns.ts'
import { Secrets } from './secrets.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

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
      tags: ['agents', 'integrations'],
      area: 'models',
      name: 'Web search and fetch',
      capabilities: { operations: ['web.*'], permissions: ['net', 'secrets'], access: { net: true, secrets: ['BRAVE', 'TAVILY', 'EXA'] } },
    },
    // Imported lazily: a boot evaluates neither the HTML parser nor the providers until the entry is enabled.
    load: async config => {
      const { webToolsPlugin } = await loadPlugin('@notrecode/web-tools')
      // A Node host can dial the address the guard approved (`node:http` with a guarded resolver); a host without one
      // keeps the guard-then-fetch order of the platform client.
      const { layerNodeHttpOptions } = await import('@effect/platform-node/NodeHttpClient')
      const declared = webToolsPlugin({ config })
      return [
        definePlugin({
          id: 'web-tools',
          version: '0.1.0',
          operations: declared.operations ?? [],
          setup: Effect.gen(function* () {
            const secrets = yield* Secrets
            return yield* webToolsPlugin({
              config,
              dns: nodeDns,
              pinnedHttp: lookup => layerNodeHttpOptions({ lookup }),
              resolveSecret: ref => secrets.resolve(ref),
            }).setup
          }),
        }),
      ]
    },
  })
