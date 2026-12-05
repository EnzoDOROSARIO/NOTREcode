import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { isMask } from '@maocode/web-plugin/icons'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Owner round 28 #3: the board's rail item drew a generic panel square. A plugin names its glyph as data (`icon:
 * 'kanban'`); a name the page has no mask for silently draws the fallback, so every declared name must be a mask, and
 * the panels the rail shows side by side must not share one.
 */

/** Every `icon: '<name>'` a plugin's `ui-metadata.ts` declares, with the panel kind or entry id it sits on. */
const declaredIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../../../plugins')
  const found: Array<{ readonly file: string; readonly id: string; readonly tag: string; readonly icon: string }> = []
  for (const plugin of yield* fs.readDirectory(root)) {
    const file = path.join(root, plugin, 'src', 'ui-metadata.ts')
    if (!(yield* fs.exists(file))) continue
    const text = yield* fs.readFileString(file)
    for (const block of text.split(/_tag: '/u).slice(1)) {
      const tag = block.slice(0, block.indexOf("'"))
      const id = /\bid: '([^']+)'/u.exec(block)?.[1] ?? ''
      const icon = /\bicon: '([^']+)'/u.exec(block)?.[1]
      if (icon !== undefined) found.push({ file: `${plugin}/src/ui-metadata.ts`, id, tag, icon })
    }
  }
  return found
})

describe('the glyphs plugins declare', () => {
  it.effect('every icon name a plugin declares is one of the page’s masks', () =>
    Effect.gen(function* () {
      const unknown = (yield* declaredIcons).filter(entry => !isMask(entry.icon)).map(entry => `${entry.file} ${entry.id}: ${entry.icon}`)
      assert.deepStrictEqual(unknown, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('the board is a kanban, and the default rail’s panels each have a glyph of their own', () =>
    Effect.gen(function* () {
      const icons = yield* declaredIcons
      const iconOf = (id: string) => icons.find(entry => entry.tag === 'PanelKind' && entry.id === id)?.icon
      assert.strictEqual(iconOf('backlog.board'), 'kanban')
      const rail = ['usage', 'goals', 'deliverables', 'vcs-history', 'compositions', 'integration-queue', 'activity', 'backlog.board', 'traces']
      const glyphs = rail.map(iconOf)
      assert.deepStrictEqual(
        rail.filter((_, index) => glyphs.indexOf(glyphs[index]) !== index),
        [],
        `two rail panels share a glyph: ${JSON.stringify(Object.fromEntries(rail.map((id, index) => [id, glyphs[index]])))}`,
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
