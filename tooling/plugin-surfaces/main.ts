import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { renderPluginSurfaces, surfaceFiles } from './generate.ts'

class SurfaceTableStale extends Schema.TaggedError<SurfaceTableStale>()('SurfaceTableStale', { message: Schema.String }) {}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const root = args.find(arg => arg !== '--check') ?? path.resolve(import.meta.dirname, '../..')
  const generated = yield* renderPluginSurfaces(root)
  for (const [index, file] of surfaceFiles.entries()) {
    const target = path.join(root, file)
    const text = generated[index] ?? ''
    if (!args.includes('--check')) yield* fs.writeFileString(target, text)
    if (args.includes('--check') && (yield* fs.readFileString(target)) !== text)
      return yield* new SurfaceTableStale({ message: `${file} is stale; run node --run regen -- --only plugin-surfaces.` })
  }
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
