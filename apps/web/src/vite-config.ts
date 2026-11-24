import { foldkit } from '@foldkit/vite-plugin'
import type { InlineConfig } from 'vite'
import { yumcssExtractVite } from 'yumcss/vite'
import { css } from './web/design/css.ts'

/**
 * The Vite config the dev server and the production build share. YumCSS runs before Foldkit's transforms: it replaces
 * every `css()` call of the views with its class string and serves the atomic stylesheet as `yumcss:css`.
 */
const vendorModule = (id: string) => id.includes('/node_modules/') && !id.includes('/effect/dist/crypto/')

export const webViteConfig = (options: { readonly root: string }): InlineConfig => ({
  root: options.root,
  configFile: false,
  logLevel: 'warn',
  plugins: [yumcssExtractVite(css), foldkit({ devToolsMcpPort: false })],
  // @foldkit/vite-plugin force-includes its own Effect entries but not the ones the transport client uses.
  // Without these the page fetches hundreds of raw Effect modules on every load instead of prebundled chunks.
  optimizeDeps: { include: ['effect/http', 'effect/socket'] },
  build: {
    // One atomic stylesheet: the lazily loaded view bodies use the same `yumcss:css` classes as the page.
    cssCodeSplit: false,
    // Libraries (Effect, Foldkit) in their own chunk: a change to the app's views does not invalidate the cached vendor
    // code. A group takes every matching module, also one only a lazy chunk uses, so Effect's crypto (the relay
    // handshake, loaded with the pairing page) stays out of it.
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'vendor', test: vendorModule }] } } },
  },
})
