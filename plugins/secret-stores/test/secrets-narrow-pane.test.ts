import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Council 2026-12-17: in a 400 px pane the Secrets table kept its three-column header and gave each name 166 px, so
 * `CHAT_BRIDGE_RELAY_TOKEN` broke mid-word. The fold keyed on the viewport (`phone`) only; a pane is a container, so the
 * same fold also needs `paneNarrow`. YumCSS folds a `css.class` literal into the page's sheet, so the declarations are
 * read from the source rather than imported.
 */
describe('the Secrets table in a narrow pane', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('folds the header and gives each name its own line, as on a phone', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const source = yield* fs.readFileString(path.join(import.meta.dirname, '../src/ui/secrets.ts'))
        const declaration = (name: string) => {
          const start = source.indexOf(`  ${name}: css.class(`)
          assert.isAtLeast(start, 0, `secrets.ts styles ${name}`)
          return source.slice(start, source.indexOf('\n', start))
        }
        assert.include(declaration('headerExtra'), "paneNarrow: { display: 'none' }")
        assert.include(declaration('nameColumn'), "paneNarrow: { flexBasis: '100%' }")
      }),
    )
  })
})
