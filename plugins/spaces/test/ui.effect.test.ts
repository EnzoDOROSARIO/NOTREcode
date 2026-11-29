import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { makeKernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { database, plugins } from './harness.ts'

/**
 * The Spaces panel: a space's page tree, one page's text, an edit box that writes with the version its read returned,
 * and the history sheet that restores a revision. `spaces` is a plugin whose tree and pages are its own operations, so
 * the panel is its own Effect UI island and the shell never learns what a page is.
 */

describe('Spaces panel', () => {
  it.effect('the spaces plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([...plugins(), layoutPlugin()])
      const entries = yield* kernel.invoke(uiContributions, {})
      const panels = entries.flatMap(entry => (entry._tag === 'PanelKind' && entry.plugin === 'spaces' ? [entry] : []))
      assert.deepStrictEqual(
        panels.map(panel => [panel.id, panel.title, panel.multiple, panel.source._tag, panel.source._tag === 'Island' ? panel.source.module : '']),
        [['spaces', 'Spaces', true, 'Island', '@maocode/spaces/ui/spaces']],
      )
    }).pipe(Effect.provide(database)),
  )
})
