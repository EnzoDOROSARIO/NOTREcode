import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { distributionFile, readDistribution } from '../composition/distribution.ts'
import { renderPluginSurfaces, surfaceFiles } from './generate.ts'

/**
 * `node tooling/plugin-surfaces/main.ts [<root>] [--check] [--distribution <file>]`: writes the surface tables.
 *
 * The tables hold the plugin packages the distribution ships, so a build generated from a smaller distribution has
 * smaller tables. Nothing in `apps/` decides that here: the distribution does.
 */

class SurfaceTableStale extends Schema.TaggedError<SurfaceTableStale>()('SurfaceTableStale', { message: Schema.String }) {}

const usage = `node tooling/plugin-surfaces/main.ts [<root>] [--check] [--distribution <file>]

Writes ${surfaceFiles.join(', ')} from the plugin packages the distribution ships.
--check                exit non-zero when a file on disk is not what this generator writes
--distribution <file>  read <file> instead of ${distributionFile}, relative to the root`

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const argv = (yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '')
  const check = argv.includes('--check')
  let root: string | undefined
  let given: string | undefined
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (argument === '--check') continue
    if (argument === '--distribution') {
      given = argv[++index]
      if (given === undefined) return yield* Console.error(`${usage}\n\n--distribution needs a file`)
      continue
    }
    if (argument === undefined || argument.startsWith('-') || root !== undefined) return yield* Console.error(`${usage}\n\nunknown argument ${argument ?? ''}`)
    root = argument
  }
  const tree = path.resolve(root ?? path.join(import.meta.dirname, '../..'))
  const distribution = yield* readDistribution({ root: tree, file: given }).pipe(
    Effect.catchTag('InvalidDistribution', error => Effect.fail(new SurfaceTableStale({ message: error.message }))),
  )
  const generated = yield* renderPluginSurfaces({ root: tree, distribution })
  for (const [index, file] of surfaceFiles.entries()) {
    const target = path.join(tree, file)
    const text = generated[index] ?? ''
    if (!check) yield* fs.writeFileString(target, text)
    if (check && (yield* fs.readFileString(target)) !== text)
      return yield* new SurfaceTableStale({ message: `${file} is stale; run node --run regen -- --only plugin-surfaces.` })
  }
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
