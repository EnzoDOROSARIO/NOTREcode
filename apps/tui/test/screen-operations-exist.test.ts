import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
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
 * The inventory read here is the one the build already keeps of every operation: the `verify-notrecode` feature map, one
 * row per namespace, which `node verification/src/scratch/main.ts map --check` compares with the registry (all built-ins
 * on) and `notre ops list` prints. A bare local boot cannot answer this: it registers only the built-ins the installation
 * has on, so the operations of a plugin that ships off (`team.list`) would read as undefined while they exist.
 *
 * A core screen is checked whether or not it says `when`: that gate hides the screen as soon as its operation is missing,
 * which is exactly the screen a renamed id breaks (`elsewhere` and `runs.elsewhere`), so honouring it would leave the one
 * hand-written screen nobody else reads unchecked.
 *
 * A plugin screen is checked once the operations its manifest row declares all exist. That gate is not a favour to the
 * row: the map is built from the CLI's contract listing, so a row naming an id the listing lacks (`federation`'s
 * `shares.list`, whose plugin contributes it but whose `contracts.ts` does not re-export it) is drift in the inventory
 * this test reads, not a key this test can hold — reported when this guard landed, fixed in `plugins/federation`.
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
      const map = yield* fs.readFileString(path.join(repository, '.agents', 'skills', 'verify-notrecode', 'references', 'feature-map.md'))
      const defined = new Set(FeatureMap.parse(map).rows.flatMap(row => row.operations))
      assert.isAbove(defined.size, 0, 'the feature map is the operation inventory: a map that parses to nothing would let every id through')
      const plugin = yield* Effect.forEach(
        contributedScreens.filter(screen => screen.operations.every(operation => defined.has(operation))),
        screen => Effect.promise(() => screen.load()),
        { concurrency: 'unbounded' },
      )
      const missing = [...ScreenRegistry.core, ...plugin].flatMap(spec =>
        named(spec)
          .filter(operation => !defined.has(operation))
          .map(operation => `${spec.id}: ${operation}`),
      )
      assert.deepStrictEqual(missing, [], 'a screen may only name operations something defines: a key on an undefined id is dead the first time it is pressed')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
