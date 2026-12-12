import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { Marketplace } from '../src/marketplace.ts'

const checkout = new URL('../../../', import.meta.url)

/**
 * Discover drew grey boxes on the bundled `notre` (2026-12-07): the screenshot lookup climbed a fixed three folders from its
 * own module, which from `apps/cli/dist/chunks/*.mjs` is `apps/`, so every built-in screenshot was "not in this build".
 * Each catalog screenshot must resolve from both places the code runs: its source file and a chunk of the bundle that
 * `notre-update` writes into the checkout.
 */
describe('built-in screenshots', () => {
  const origins = {
    source: new URL('plugins/plugin-manager/src/marketplace.ts', checkout),
    bundle: new URL('apps/cli/dist/chunks/plugin-x.mjs', checkout),
  }
  for (const [where, from] of Object.entries(origins))
    it.effect(`every screenshot the catalog names resolves to a servable image from the ${where}`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const lines = yield* Marketplace.data
        const named = [...lines.values()].flatMap(line =>
          line.screenshots.flatMap(pair => [pair.desktop, pair.phone].filter(file => file !== null).map(file => ({ id: line.id, file }))),
        )
        assert.isAbove(named.length, 0)
        const unserved: Array<string> = []
        for (const each of named) {
          const real = yield* Marketplace.builtinScreenshot({ id: each.id, file: each.file, from }).pipe(
            Effect.catch(failure => Effect.succeed(failure.message)),
          )
          const info = real.startsWith('/') ? yield* fs.stat(real) : undefined
          if (info === undefined || !/\.(png|webp|jpe?g)$/u.test(real) || Number(info.size) > 2 * 1024 * 1024) unserved.push(`${each.id}: ${real}`)
        }
        assert.deepStrictEqual(unserved.slice(0, 5), [], `${unserved.length} of ${named.length} screenshots are not served`)
      }).pipe(Effect.provide(NodeServices.layer)),
    )
})
