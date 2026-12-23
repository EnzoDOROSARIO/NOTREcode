import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { readDistribution } from '../composition/distribution.ts'
import { renderPluginSurfaces, surfaceFiles } from './generate.ts'

/**
 * `node tooling/plugin-surfaces/main.ts [<root>] [--check]`: writes the surface tables.
 *
 * The tables hold the plugin packages the distribution ships, so a build generated from a smaller distribution has
 * smaller tables. Nothing in `apps/` decides that here: the distribution does.
 */

class SurfaceTableStale extends Schema.TaggedError<SurfaceTableStale>()('SurfaceTableStale', { message: Schema.String }) {}

const usage = `node tooling/plugin-surfaces/main.ts [<root>] [--check]

Writes ${surfaceFiles.join(', ')} from the plugin packages the distribution ships.
--check  exit non-zero when a file on disk is not what this generator writes`

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const argv = (yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '')
  const check = argv.includes('--check')
  const unknown = argv.filter(argument => argument !== '--check' && argument.startsWith('-'))
  const roots = argv.filter(argument => !argument.startsWith('-'))
  if (unknown.length > 0 || roots.length > 1) return yield* Console.error(`${usage}\n\nunknown argument ${[...unknown, ...roots.slice(1)].join(' ')}`)
  const tree = path.resolve(roots[0] ?? path.join(import.meta.dirname, '../..'))
  const distribution = yield* readDistribution({ root: tree }).pipe(
    Effect.catchTag('InvalidDistribution', error => Effect.fail(new SurfaceTableStale({ message: error.message }))),
  )
  const generated = yield* renderPluginSurfaces({ root: tree, distribution })
  const stale: Array<string> = []
  for (const [index, file] of surfaceFiles.entries()) {
    const target = path.join(tree, file)
    const text = generated[index] ?? ''
    if (!check) yield* fs.writeFileString(target, text)
    if (check && (yield* fs.readFileString(target).pipe(Effect.orElseSucceed(() => ''))) !== text) stale.push(file)
  }
  if (stale.length > 0)
    return yield* new SurfaceTableStale({
      message: `${stale.join(' and ')} ${stale.length === 1 ? 'is' : 'are'} stale; run node --run regen -- --only plugin-surfaces.`,
    })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
