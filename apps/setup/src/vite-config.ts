import { css } from '@maocode/design/css'
import type { InlineConfig } from 'vite'
import { yumcssExtractVite } from 'yumcss/vite'

/**
 * The one Vite config the dev server and the packaged build share. YumCSS extracts every css() call of the setup
 * app's own views and of the shared discover-ui components into one atomic stylesheet, so the page and its lazy
 * chunks agree on the design tokens; nothing here is a second design system.
 */
const scannedSources = [/\/apps\/setup\/src\//, /\/packages\/discover-ui\/src\//]

export const setupViteConfig = (options: { readonly root: string }): InlineConfig => ({
  root: options.root,
  configFile: false,
  logLevel: 'warn',
  plugins: [yumcssExtractVite(css, { root: options.root, include: scannedSources })],
  build: {
    // One atomic stylesheet: a lazy chunk uses the same classes as the first screen.
    cssCodeSplit: false,
    // The bridge answers with a CSP of script-src 'self': no inline module-preload polyfill.
    modulePreload: { polyfill: false },
    target: 'es2022',
  },
})
