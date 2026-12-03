import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { stagedDist } from '../src/staged-dist.ts'

it.live('a failed build leaves the previous dist', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const out = yield* fs.makeTempDirectoryScoped()
    yield* fs.makeDirectory(path.join(out, 'dist'))
    yield* fs.writeFileString(path.join(out, 'dist', 'old.html'), 'old')
    const result = yield* Effect.result(
      stagedDist({ out, build: staging => fs.writeFileString(path.join(staging, 'partial.html'), 'x').pipe(Effect.andThen(Effect.fail('astro exited 1'))) }),
    )
    assert.strictEqual(result._tag, 'Failure')
    assert.isTrue(yield* fs.exists(path.join(out, 'dist', 'old.html')))
    assert.isFalse(yield* fs.exists(path.join(out, 'dist', 'partial.html')))
    assert.isFalse(yield* fs.exists(path.join(out, 'dist.next')))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)
