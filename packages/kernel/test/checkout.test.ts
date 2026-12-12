import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, type Scope } from 'effect'
import { checkoutAbove, checkoutOf } from '../src/checkout.ts'

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 30_000)

describe('the checkout this code runs from', () => {
  live('finds the checkout above a module of this repository, from the deepest directory', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      assert.strictEqual(yield* checkoutOf(import.meta.url), root)
      assert.strictEqual(Option.getOrNull(yield* checkoutAbove(path.join(root, 'plugins', 'fork-sync', 'src'))), root)
    }),
  )

  live('finds the nearest one, not the outer one', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const outer = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-checkout-' })
      const nested = path.join(outer, 'apps', 'cli', 'test')
      yield* fs.makeDirectory(nested, { recursive: true })
      yield* fs.writeFileString(path.join(outer, 'apps', 'cli', 'build.ts'), '')
      assert.strictEqual(Option.getOrNull(yield* checkoutAbove(path.join(outer, 'apps', 'cli', 'src'))), outer)
    }),
  )

  live('answers none above a directory outside any checkout, and keeps no miss: a marker added later is found', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-no-checkout-' })
      assert.isTrue(Option.isNone(yield* checkoutAbove(scratch)))
      yield* fs.makeDirectory(path.join(scratch, 'apps', 'cli'), { recursive: true })
      yield* fs.writeFileString(path.join(scratch, 'apps', 'cli', 'build.ts'), '')
      assert.strictEqual(Option.getOrNull(yield* checkoutAbove(scratch)), scratch)
    }),
  )
})
