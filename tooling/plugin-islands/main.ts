import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { pluginIslandsFile, renderPluginIslands } from './generate.ts'

class IslandTableStale extends Schema.TaggedError<IslandTableStale>()('IslandTableStale', { message: Schema.String }) {}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const root = args.find(arg => arg !== '--check') ?? path.resolve(import.meta.dirname, '../..')
  const file = path.join(root, pluginIslandsFile)
  const generated = yield* renderPluginIslands(root)
  if (!args.includes('--check')) return yield* fs.writeFileString(file, generated)
  if ((yield* fs.readFileString(file)) !== generated)
    return yield* new IslandTableStale({ message: 'Island table stale; run node --run regen -- --only plugin-islands.' })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
