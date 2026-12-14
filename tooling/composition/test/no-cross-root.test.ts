import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { CompositionGuards } from '../guards.ts'
import { expectFrozen } from './frozen-guard.ts'

describe('a package is imported by name, never by a relative path from another root (G12)', () => {
  it.effect('reports a relative import that leaves its root, and keeps one that stays inside it', () => {
    const text = [
      "import { scene } from '../../../tooling/ui-scenes/scene.ts'",
      "import type { Page } from '../../../apps/web/test/served-app.ts'",
      "import { own } from '../src/plugin.ts'",
      "import { neighbour } from '../../members/src/plugin.ts'",
      "const later = () => import('../../../packages/kernel/src/index.ts')",
    ].join('\n')
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* CompositionGuards.crossRootImports({ path: 'plugins/runs/ui/scenes.ts', text }), [
        '../../../tooling/ui-scenes/scene.ts',
        '../../../apps/web/test/served-app.ts',
        '../../../packages/kernel/src/index.ts',
      ])
    })
  })

  // reason: parses every source of the four roots that writes a `../` specifier
  it.effect('G12: no relative import crosses roots beyond the frozen list', () => expectFrozen('no-cross-root'), 60_000)
})
