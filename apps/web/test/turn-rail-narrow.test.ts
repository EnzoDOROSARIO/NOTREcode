import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * QA 2026-12-12 #4: on a phone the `All turns` bar covered `Worked for…`. A narrow pane makes the rail a relative row,
 * and its reset was the `inset: auto` shorthand: as atoms, the wide rail's `top: 20px` longhand won and pushed the bar
 * 20 px down over the transcript. YumCSS folds a `css.class` literal into the page's sheet (an exported or imported
 * constant is not folded), so the declarations are read from the source rather than imported.
 */
describe('the turn rail on a narrow pane', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('resets every offset the wide rail sets by name, never through the inset shorthand', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const source = yield* fs.readFileString(path.join(import.meta.dirname, '../../../plugins/threads/src/ui/thread-panel-part.ts'))
        const start = source.indexOf('  rail: css.class({')
        assert.isAtLeast(start, 0, 'thread-panel-part.ts styles the rail as styles.rail')
        const declaration = source.slice(start, source.indexOf('\n  }),', start))
        const condition = declaration.indexOf("'@container (inline-size < 768px)'")
        assert.isAtLeast(condition, 0, 'the rail has a narrow-pane rule')
        const wide = declaration.slice(0, condition)
        // The narrow rule's own declarations, not its `[data-find-open]` one (which resets `top` for an open find row).
        const narrow = declaration.slice(condition).split("'&[data-find-open]'")[0] ?? ''
        assert.include(narrow, "position: 'relative'")
        for (const offset of ['top', 'right', 'bottom']) {
          assert.match(wide, new RegExp(`^    ${offset}: '`, 'mu'), `the wide rail sets ${offset}`)
          assert.include(narrow, `${offset}: 'auto'`, `${offset} is reset on a narrow pane`)
        }
        assert.notInclude(narrow, 'inset', 'the shorthand loses to the wide atoms')
      }),
    )
  })
})
