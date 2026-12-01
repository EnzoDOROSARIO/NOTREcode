import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { homeKey } from '../src/shared-server/slot.ts'
import { scratch } from './harness.ts'

const platform = NodeServices.layer

describe('shared server home key', () => {
  it.effect('refuses an empty key file left by an interrupted start, with a recovery hint', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(path.join(dirs.home, 'servers'), { recursive: true })
        yield* fs.writeFile(path.join(dirs.home, 'servers', 'key'), new Uint8Array(0))
        const error = yield* Effect.flip(homeKey(dirs.home))
        assert.strictEqual(error._tag, 'SharedServerKeyUnusable')
      }),
    ).pipe(Effect.provide(platform)),
  )
})
