// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/docklayout/contracts'
import { Kernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { scratch, session } from './harness.ts'

/**
 * The Packs panel (`VISION.md` line 380, `COMPARISON.md` "Shareable packs"): the packs this installation knows
 * (`packs.list`), one pack's item-by-item diff before anything is written (`packs.preview`), the install a person
 * confirms (`packs.install`), and the current setup as a shareable document (`packs.export`). Nothing here installs
 * without the confirmation step.
 *
 * The panel is a plugin-owned Effect UI island (`ui-metadata.ts`): the layout lists its kind and the page fetches
 * `@maocode/plugin-manager/ui/packs` when it is drawn.
 */

/** Booting the runtime loads every built-in and writes a fresh home; the default 10 s is for a unit of code, not a boot. */
const boots = 30_000

describe('Packs panel', () => {
  it.effect(
    'ui.contributions lists the packs panel for plugin-manager, as a bundled island',
    () =>
      Effect.gen(function* () {
        const { home } = yield* scratch
        const panels = yield* session({
          home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const entries = yield* kernel.invoke(uiContributions, {})
            return entries.flatMap(entry => (entry._tag === 'PanelKind' ? [entry] : []))
          }),
        })
        const packs = panels.find(entry => entry.id === 'packs')
        assert.isDefined(packs, 'the plugin manager offers a Packs panel: pack browsing has no view without it')
        assert.strictEqual(packs.plugin, 'plugin-manager')
        assert.strictEqual(packs.title, 'Packs')
        assert.deepStrictEqual(packs.source, { _tag: 'Island', module: '@maocode/plugin-manager/ui/packs' })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
