import { css } from '@maocode/design'
import { foldkit } from '@foldkit/vite-plugin'
import type { InlineConfig } from 'vite'
import { yumcssExtractVite } from 'yumcss/vite'

/** Calls that only build a value, so unused schemas drop out of a chunk (the same list as apps/web's build). */
export const pureCalls = [
  'Schema.Struct',
  'Schema.TaggedStruct',
  'Schema.TaggedError',
  'Schema.Union',
  'Schema.Literal',
  'Schema.Literals',
  'Schema.Array',
  'Schema.NonEmptyArray',
  'Schema.Record',
  'Schema.NullOr',
  'Schema.optionalKey',
  'Schema.Json',
  'Schema.Unknown',
  'Schema.fromJsonString',
  'Schema.suspend',
  'defineOperation',
]

/** The demo page's Vite config: YumCSS before Foldkit's transforms, like the web shell. */
export const demoViteConfig = (root: string): InlineConfig => ({
  root,
  configFile: false,
  logLevel: 'warn',
  // The stylesheet is generated from a scan of `root` (default: the process's cwd); pin it to the package so the
  // workbench's own atoms are in the sheet wherever the server is started from.
  plugins: [yumcssExtractVite(css, { root: `${import.meta.dirname}/../..` }), foldkit({ devToolsMcpPort: false })],
  server: { host: '127.0.0.1' },
  build: { rolldownOptions: { treeshake: { manualPureFunctions: pureCalls } } },
})
