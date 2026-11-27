import { foldkit } from '@foldkit/vite-plugin'
import type { InlineConfig } from 'vite'
import { yumcssExtractVite } from 'yumcss/vite'
import { css } from './web/design/css.ts'

/**
 * The Vite config the dev server and the production build share. YumCSS runs before Foldkit's transforms: it replaces
 * every `css()` call of the views with its class string and serves the atomic stylesheet as `yumcss:css`.
 */
/**
 * Calls that only build a value, so a contract module's unused schemas and operations drop out of the page: a
 * `defineOperation` or `Schema.Struct` at module scope is otherwise kept as a possible side effect. Constructors only:
 * `Schema.asserts` / `Schema.decodeUnknownSync` statements throw on purpose and must stay.
 */
const schemaConstructors = [
  'Schema.Struct',
  'Schema.TaggedStruct',
  'Schema.TaggedError',
  'Schema.TaggedClass',
  'Schema.Class',
  'Schema.Union',
  'Schema.Literal',
  'Schema.Literals',
  'Schema.Array',
  'Schema.NonEmptyArray',
  'Schema.Record',
  'Schema.Tuple',
  'Schema.NullOr',
  'Schema.optionalKey',
  'Schema.optional',
  'Schema.String',
  'Schema.Number',
  'Schema.Int',
  'Schema.Boolean',
  'Schema.NonEmptyString',
  'Schema.Json',
  'Schema.Unknown',
  'Schema.fromJsonString',
  'Schema.suspend',
]

const repositoryRoot = new URL('../../..', import.meta.url).pathname

/** Bundled plugin islands share the page's atomic stylesheet even though their JavaScript loads later. */
const scannedSources = [/\/apps\/web\/src\//, /\/packages\/(?:docklayout|design|web-plugin)\/src\//, /\/plugins\/[^/]+\/src\/ui\//]

/**
 * The stylesheet comes from a scan, not the module graph: rooted at the repository so an atom only the layout uses is
 * emitted whatever directory the server started in. HMR reloads the preset by a URL from Vite's own root
 * (patches/yumcss@0.0.0.patch): with the scan root, any file change made it load `/packages/design/src/index.ts`
 * under apps/web and show the error overlay.
 */
export const cssExtractor = () => yumcssExtractVite(css, { root: repositoryRoot, include: scannedSources })

/** Libraries only a lazy chunk uses stay out of `vendor` (a group takes every match): Effect's crypto (the relay
 * handshake), XState (the layout's drag and layout machines, in its lazy body), the opt-in WebMCP polyfill
 * (`@mcp-b/*` with its MCP SDK and zod, plugins/webmcp) and Yjs with lib0 (the shared-draft editor, `draft-sync.ts`). */
const lazyOnly = [
  '/effect/dist/crypto/',
  // Effect UI: never in vendor (its docs: a vendor group pulls lazy-only framework modules into the initial load).
  '/@effect/ui/',
  '/@effect/ui-kit/',
  '/xstate/',
  '/@mcp-b/',
  '/@w3c/webmcp-polyfill/',
  '/webmcp-types/',
  '/@modelcontextprotocol/',
  '/zod/',
  '/yjs/',
  '/lib0/',
  // The transcript's Mermaid fence owns the custom element binding and the split Pele renderer.
  '/foldkit/dist/customElement/',
  '/pele/',
  // The invite sheet's QR code (`plugins/invites`' `uqr`, a browser island): its own lazy chunk, never vendor.
  '/uqr/',
]
const vendorModule = (id: string) => id.includes('/node_modules/') && !lazyOnly.some(path => id.includes(path))

export const webViteConfig = (options: { readonly root: string }): InlineConfig => ({
  root: options.root,
  configFile: false,
  logLevel: 'warn',
  plugins: [cssExtractor(), foldkit({ devToolsMcpPort: false })],
  // @foldkit/vite-plugin force-includes its own Effect entries but not the ones the transport client uses.
  // Without these the page fetches hundreds of raw Effect modules on every load instead of prebundled chunks.
  optimizeDeps: { include: ['effect/http', 'effect/socket'] },
  build: {
    // One atomic stylesheet: the lazily loaded view bodies use the same `yumcss:css` classes as the page.
    cssCodeSplit: false,
    // Libraries (Effect, Foldkit) in their own chunk: a change to the app's views does not invalidate the cached vendor
    // code. A group takes every matching module, also one only a lazy chunk uses, so Effect's crypto (the relay
    // handshake, loaded with the pairing page) stays out of it.
    rolldownOptions: {
      treeshake: { manualPureFunctions: [...schemaConstructors, 'defineOperation'] },
      output: { codeSplitting: { groups: [{ name: 'vendor', test: vendorModule }] } },
    },
  },
})
