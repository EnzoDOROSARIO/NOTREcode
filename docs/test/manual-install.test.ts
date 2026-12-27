import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

it.effect('the manual install stops on a failed checksum without closing the interactive shell', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const guide = yield* fs.readFileString(path.resolve(import.meta.dirname, '../start/quick-start.md'))
    const snippet = guide.split('\x60\x60\x60sh').find((block) => block.includes('shasum -a 256 -c -'))?.split('\x60\x60\x60')[0]
    assert.match(snippet ?? '', /^\s*\(\s*set -e\s+[\s\S]*shasum -a 256 -c -\s+mv "\$ASSET" notre[\s\S]*\)\s*$/)
  }).pipe(Effect.provide(NodeServices.layer)),
)
