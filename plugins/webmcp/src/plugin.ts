import { contributeUi } from '@maocode/docklayout/contracts'
import { serveUiFolder } from '@maocode/docklayout/serve-ui'
import { Host } from '@maocode/host'
import { contribute, definePlugin, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { resolveSetting } from '@maocode/runtime-contracts/config-resolve'
import { Effect, Layer, Option, Path, Schema } from 'effect'
import { Devtools } from './devtools.ts'
import { defaultDevtools, defaultOrigins, operations, pageCallOp, pageToolsOp, webmcpPage, WebMcpOptions } from './contracts.ts'
import { originAllowed } from './origins.ts'
import { runPageCall, runPageTools, type PageChannelSettings } from './pages.ts'
import { isWildcardHost, servedOriginPatterns } from './served.ts'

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
        lines: ['allowed: {allowed}', 'operations: {operations}', 'page actions: {pageActions}', 'origins: {origins|join: , }', '{reason}'],
      },
    },
    {
      _tag: 'Tool',
      operation: pageToolsOp.id,
      title: 'The tools an open maocode page registered',
      cli: { capabilities: [] },
      render: {
        _tag: 'Table',
        rows: 'tools',
        columns: [
          { label: 'TOOL', value: '{name}' },
          { label: 'WHAT', value: '{description|default:(no description)}' },
        ],
        empty: 'the page registered no tools',
        after: ['{page.url} · {devtools}'],
      },
    },
    {
      _tag: 'Tool',
      operation: pageCallOp.id,
      title: 'Call one of the open page’s tools',
      cli: { positional: ['tool'], capabilities: [] },
      render: { _tag: 'Text', lines: ['{text}'] },
    },
  ],
})

/** The `ui/` folder next to `src/`, served to the page through `ui.module`. */
const uiRoot = Effect.gen(function* () {
  const path = yield* Path.Path
  return path.resolve(yield* path.fromFileUrl(new URL('..', import.meta.url)))
})

/**
 * Settings › WebMCP: the switch for the MCP-B polyfill. The opt-in is this browser's own (`localStorage`), so the
 * section is a page module, not a sandboxed frame (a frame has no page storage). Disabling the plugin removes it with
 * the feature check.
 */
export const settingsSection = {
  _tag: 'SlotItem',
  plugin: 'webmcp',
  slot: 'settings.sections',
  id: 'webmcp.settings',
  title: 'WebMCP',
  source: { _tag: 'Module', path: 'ui/settings.js' },
} as const

/**
 * The server half of WebMCP: which origins may register tools (loopback and the origins this installation serves, or
 * `webmcp.origins` when set), and the page channel (`page.tools` / `page.call`) that drives an open page over the Chrome DevTools
 * protocol. The page half (`./bridge`) runs in the browser, loaded only when this plugin is on and the browser offers
 * `document.modelContext`.
 */
export const makeWebMcpPlugin = (options: WebMcpOptions = {}) =>
  definePlugin({
    id: 'webmcp',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(WebMcpOptions)(options)
      const host = yield* Host
      const http = yield* Layer.build(Devtools.layer)
      const channel: PageChannelSettings = { devtools: settings.devtools ?? defaultDevtools, http }
      /** The origins this installation serves, read per call: `server.host`/`server.port` apply on reconnect, not at boot. */
      const served = Effect.gen(function* () {
        const hostSetting = yield* resolveSetting({ key: 'server.host', schema: Schema.String })
        const portSetting = yield* resolveSetting({ key: 'server.port', schema: Schema.Int })
        const publicUrlSetting = yield* resolveSetting({ key: 'federation.publicUrl', schema: Schema.NullOr(Schema.String) })
        const serverHost = Option.getOrUndefined(hostSetting)
        return servedOriginPatterns({
          host: serverHost,
          port: Option.getOrUndefined(portSetting),
          publicUrl: Option.getOrUndefined(publicUrlSetting) ?? undefined,
          addresses: serverHost !== undefined && isWildcardHost(serverHost) ? yield* host.networkAddresses : [],
        })
      })
      return [
        contribute(webmcpPage).impl({
          name: 'config',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const patterns = settings.origins ?? [...defaultOrigins, ...(yield* served)]
              const allowed = originAllowed({ origin: input.origin, patterns })
              return {
                allowed,
                reason: allowed
                  ? ''
                  : `${input.origin} is not allowed: it is neither loopback nor an origin this installation serves, and webmcp.origins does not list it. Add it (\`mao config set webmcp.origins '[…, "${input.origin}"]'\`, the list replaces the defaults, or Settings → General → webmcp) to let agents drive this page.`,
                operations: settings.operations ?? true,
                pageActions: settings.pageActions ?? true,
                surface: settings.surface ?? {},
                origins: patterns,
              }
            }),
        }),
        contribute(pageToolsOp).impl({ name: 'devtools', run: input => runPageTools({ input, channel }) }),
        contribute(pageCallOp).impl({ name: 'devtools', run: input => runPageCall({ input, channel }) }),
        whenLoaded(exposures),
        yield* serveUiFolder({ plugin: 'webmcp', root: yield* uiRoot }),
        contributeUi({ plugin: 'webmcp', entries: [settingsSection] }),
      ]
    }),
  })

export const webmcpPlugin = makeWebMcpPlugin()
