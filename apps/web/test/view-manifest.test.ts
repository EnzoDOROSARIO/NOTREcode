import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { type ManifestChunk, tableViewsOf, type ViewTable, viewManifestOf } from '../src/view-manifest.ts'

/**
 * The served build's manifest (`src/view-manifest.ts`): which views a page may swap in place and when only a reload
 * brings the new code. Content hashes only, so two builds of one tree agree.
 */

const hash = async (text: string) => text

const chunk = (
  fileName: string,
  links: { readonly imports?: ReadonlyArray<string>; readonly lazy?: ReadonlyArray<string>; readonly entry?: boolean } = {},
): ManifestChunk => ({
  fileName,
  imports: links.imports ?? [],
  dynamicImports: links.lazy ?? [],
  isEntry: links.entry === true,
})

/** An entry with a vendor chunk and a lazy shell part, one table with two views sharing a chunk. */
const build = (options: { readonly health: string; readonly vendor: string; readonly palette: string }) => {
  const chunks = [
    chunk('assets/index-E.js', { entry: true, imports: [options.vendor], lazy: ['views/island-loaders.js', options.palette] }),
    chunk(options.vendor),
    chunk(options.palette, { imports: [options.vendor] }),
    chunk('views/island-loaders.js', { lazy: [options.health, 'assets/discover-D.js'] }),
    chunk(options.health, { imports: [options.vendor, 'assets/rows-R.js'] }),
    chunk('assets/discover-D.js', { imports: ['assets/rows-R.js'] }),
    chunk('assets/rows-R.js'),
  ]
  const tables: ReadonlyArray<ViewTable> = [
    {
      kind: 'island',
      fileName: 'views/island-loaders.js',
      views: [
        { key: 'health', fileName: options.health },
        { key: 'discover', fileName: 'assets/discover-D.js' },
      ],
    },
  ]
  return viewManifestOf({ chunks, tables, stylesheet: 'assets/style-S.css', hash })
}

describe('the view manifest', () => {
  it.effect('a changed view moves its own hash only; the shell and the other views stay', () =>
    Effect.promise(async () => {
      const before = await build({ health: 'assets/health-A.js', vendor: 'assets/vendor-V.js', palette: 'assets/palette-P.js' })
      const after = await build({ health: 'assets/health-B.js', vendor: 'assets/vendor-V.js', palette: 'assets/palette-P.js' })
      assert.strictEqual(after.shell, before.shell, 'the shell never goes through the table')
      assert.notStrictEqual(after.views['island:health'], before.views['island:health'])
      assert.strictEqual(after.views['island:discover'], before.views['island:discover'])
      assert.notStrictEqual(after.build, before.build)
      assert.deepStrictEqual(
        await build({ health: 'assets/health-A.js', vendor: 'assets/vendor-V.js', palette: 'assets/palette-P.js' }),
        before,
        'one tree, one manifest',
      )
    }),
  )

  it.effect('a change the shell reaches, lazily too, moves the shell, and a view does not count shell chunks as its own', () =>
    Effect.promise(async () => {
      const before = await build({ health: 'assets/health-A.js', vendor: 'assets/vendor-V.js', palette: 'assets/palette-P.js' })
      const palette = await build({ health: 'assets/health-A.js', vendor: 'assets/vendor-V.js', palette: 'assets/palette-Q.js' })
      assert.notStrictEqual(palette.shell, before.shell, 'a lazy shell part is shell code')
      assert.strictEqual(palette.views['island:health'], before.views['island:health'])
      assert.notInclude(before.views['island:health'] ?? '', 'vendor', 'the vendor chunk belongs to the shell')
      assert.include(before.views['island:health'] ?? '', 'assets/rows-R.js', 'a chunk only views share is theirs')
    }),
  )

  it('reads each key and chunk out of a table chunk, minified or not', () => {
    const minified =
      'const t={health:()=>e(()=>import("../assets/health-component-Ab12Cd34.js"),__vite__mapDeps([0,1])).then(o=>({component:o.Health})),"@maocode/threads/ui/thread-list":()=>e(()=>import("../assets/thread-list-Zz99Yy88.js"),__vite__mapDeps([2]))};'
    assert.deepStrictEqual(tableViewsOf({ code: minified, fileName: 'views/island-loaders.js' }), [
      { key: 'health', fileName: 'assets/health-component-Ab12Cd34.js' },
      { key: '@maocode/threads/ui/thread-list', fileName: 'assets/thread-list-Zz99Yy88.js' },
    ])
    const plain = "export const pluginIslands = {\n  '@maocode/x/ui/a': () => import('./a-11111111.js'),\n}"
    assert.deepStrictEqual(tableViewsOf({ code: plain, fileName: 'views/plugin-islands.js' }), [{ key: '@maocode/x/ui/a', fileName: 'views/a-11111111.js' }])
  })
})
