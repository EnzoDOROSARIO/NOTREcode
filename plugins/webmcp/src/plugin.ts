import { contribute, definePlugin, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'
import { defaultOrigins, operations, webmcpPage, WebMcpOptions } from './contracts.ts'
import { originAllowed } from './origins.ts'

const exposures = exposeTools({
  name: 'webmcp',
  entries: [
    {
      _tag: 'Tool',
      operation: webmcpPage.id,
      title: 'What the web UI registers as WebMCP tools',
      cli: { positional: ['origin'], capabilities: [] },
      render: {
        _tag: 'Text',
        lines: ['allowed: {allowed}', 'operations: {operations}', 'page actions: {pageActions}', '{reason}'],
      },
    },
  ],
})

/**
 * The server half of WebMCP: which origins may register tools and which tools. The page half (`./bridge`) runs in the
 * browser, loaded only when this plugin is on and the browser offers `document.modelContext`.
 */
export const makeWebMcpPlugin = (options: WebMcpOptions = {}) =>
  definePlugin({
    id: 'webmcp',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(WebMcpOptions)(options)
      const patterns = settings.origins ?? defaultOrigins
      return [
        contribute(webmcpPage).impl({
          name: 'config',
          strength: 'default',
          run: input =>
            Effect.sync(() => {
              const allowed = originAllowed({ origin: input.origin, patterns })
              return {
                allowed,
                reason: allowed
                  ? ''
                  : `${input.origin} is not in webmcp.origins; add it (\`mao config set webmcp.origins '[…, "${input.origin}"]'\`, or Settings → General → webmcp) to let agents drive this page.`,
                operations: settings.operations ?? true,
                pageActions: settings.pageActions ?? true,
              }
            }),
        }),
        whenLoaded(exposures),
      ]
    }),
  })

export const webmcpPlugin = makeWebMcpPlugin()
