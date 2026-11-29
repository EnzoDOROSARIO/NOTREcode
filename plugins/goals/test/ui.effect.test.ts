// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/docklayout/contracts'
import { Kernel } from '@maocode/kernel'
import type { ScriptedTurn } from '@maocode/models'
import type { ModelRequest } from '@maocode/models/contracts'
import { Effect, FileSystem } from 'effect'
import { session } from './harness.ts'

/**
 * The Goals panel (`plans/work/plugin-ui.md` §7, row `goals`): the goals plugin declares a panel kind, an Effect UI
 * island, so the palette opens the goals of this installation without the page paying for the panel's code until it is
 * drawn. The scene tests in this file drive the component itself.
 */

/** Every turn says nothing: this file reads the plugin's contributions, it runs no goal round. */
const idle = (_request: ModelRequest): ScriptedTurn => ({ text: ['idle'] })

describe('Goals panel', () => {
  it.live('the goals plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      const home = yield* Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.makeTempDirectoryScoped({ prefix: 'maocode-goals-ui-' }))
      yield* session({
        home,
        script: idle,
        use: Effect.gen(function* () {
          const kernel = yield* Kernel
          const entries = yield* kernel.invoke(uiContributions, {})
          const panels = entries.flatMap(entry => (entry._tag === 'PanelKind' && entry.plugin === 'goals' ? [entry] : []))
          assert.deepStrictEqual(
            panels.map(panel => [panel.id, panel.title, panel.source._tag, panel.source._tag === 'Island' ? panel.source.module : panel.source._tag]),
            [['goals', 'Goals', 'Island', '@maocode/goals/ui/goals']],
          )
        }),
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
