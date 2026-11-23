import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Layer, Path } from 'effect'
import { Digest } from 'effect/crypto'
import { noteOperations } from './contracts.ts'
import { contractManifest } from './manifest.ts'

export const manifestPath = Effect.gen(function* () {
  const path = yield* Path.Path
  return yield* path.fromFileUrl(new URL('../contracts.manifest.json', import.meta.url))
}).pipe(Effect.orDie)

export const renderManifest = Effect.map(contractManifest(noteOperations), manifest => `${JSON.stringify(manifest, null, 2)}\n`)

if (import.meta.main) {
  const write = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const target = yield* manifestPath
    yield* fs.writeFileString(target, yield* renderManifest)
    yield* Console.log(`wrote ${target}`)
  })
  NodeRuntime.runMain(write.pipe(Effect.provide(Layer.merge(NodeServices.layer, Digest.layerWebCrypto))))
}
