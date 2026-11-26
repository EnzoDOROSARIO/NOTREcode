import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import wabt from 'wabt'

/** Assembles text.wat with wabt (WebAssembly compiled to JS, so no native toolchain is needed). */
export const assembleWasm = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const source = yield* fs.readFileString(path.join(directory, 'text.wat'))
  const assembler = yield* Effect.promise(() => wabt())
  const module = assembler.parseWat('text.wat', source)
  try {
    module.validate()
    return { file: path.join(directory, 'text.wasm'), bytes: module.toBinary({}).buffer }
  } finally {
    module.destroy()
  }
})

if (import.meta.main)
  NodeRuntime.runMain(
    Effect.gen(function* () {
      const built = yield* assembleWasm
      yield* FileSystem.FileSystem.use(fs => fs.writeFile(built.file, built.bytes))
      yield* Effect.log(`wrote ${built.file} (${built.bytes.length} bytes)`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
