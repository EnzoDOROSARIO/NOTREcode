import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { ScreenAvailability } from '@maocode/cli-plugin/tui'
import { Effect, FileSystem, Path } from 'effect'
import { contributedScreens } from '../src/app/screens.gen.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import type { ScreenSpec } from '../src/app/screens/spec.ts'
import { FeatureMap } from '../../../verification/src/scratch/feature-map.ts'

/**
 * A screen names its operations by id, one hand-written string per read and per key: `team.list` fills its rows,
 * `team.feed` the threads of a teammate, `a` answers a join request. An id no operation defines is not a screen waiting
 * for a plugin to grow it — it is a key that fails the first time somebody presses it, and the screen tests around it do
 * not notice because they build their commands by hand.
 *
 * The inventory read here is the one the build already keeps of every operation: the `verify-maocode` feature map, one
 * row per namespace, which `node verification/src/scratch/main.ts map --check` compares with the registry (all built-ins
 * on) and `mao ops list` prints. A bare local boot cannot answer this: it registers only the built-ins the installation
 * has on, so the operations of a plugin that ships off (`team.list`) would read as undefined while they exist.
 *
 * A plugin screen is checked once the operations its manifest row declares all exist: the registry's own gate offers it
 * on a remote from that row, and a row that already names an undefined id (`federation`'s `shares.list`, reported with
 * this guard's landing) is a declaration to fix, not a key this test can hold.
 */

/** Every id a screen names: what it reads first, its second read, its typed filter, and each row key's operation. */
const named = (spec: ScreenSpec): ReadonlyArray<string> => [
  spec.load.operation,
  ...(spec.also === undefined ? [] : [spec.also.operation]),
  ...(spec.filter === undefined ? [] : [spec.filter.operation]),
  ...spec.actions.map(action => action.operation),
]

describe('every TUI screen works on an operation something defines', () => {
  it.effect('every screen the TUI offers names operations in the operation registry', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = path.resolve(import.meta.dirname, '..', '..', '..')
      const map = yield* fs.readFileString(path.join(repository, '.agents', 'skills', 'verify-maocode', 'references', 'feature-map.md'))
      const defined = new Set(FeatureMap.parse(map).rows.flatMap(row => row.operations))
      assert.isAbove(defined.size, 0, 'the feature map is the operation inventory: a map that parses to nothing would let every id through')
      const availability: ScreenAvailability = { channel: 'local', selected: null, tools: [...defined].map(operation => ({ operation })) }
      // Core screens gate themselves; a plugin screen is declared data first, so its row decides whether it is checked.
      const core = ScreenRegistry.core.filter(screen => screen.when === undefined || screen.when(availability))
      const declared = contributedScreens.filter(screen => screen.operations.every(operation => defined.has(operation)))
      const plugin = yield* Effect.forEach(declared, screen => Effect.promise(() => screen.load()), { concurrency: 'unbounded' })
      const missing = [...core, ...plugin]
        .filter(spec => spec.when === undefined || spec.when(availability))
        .flatMap(spec =>
          named(spec)
            .filter(operation => !defined.has(operation))
            .map(operation => `${spec.id}: ${operation}`),
        )
      assert.deepStrictEqual(missing, [], 'a screen may only name operations something defines: a key on an undefined id is dead the first time it is pressed')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
