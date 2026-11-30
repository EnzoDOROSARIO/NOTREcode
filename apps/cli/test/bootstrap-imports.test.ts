import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { CompositionImports, type SourceFile } from '../../../tooling/composition/imports.ts'
import { CompositionWorkspace } from '../../../tooling/composition/workspace.ts'

/**
 * The files this process runs before any plugin is loaded: the entry (`main.ts`), the last-known-good path it falls back
 * to (`lkg/`), and the command that has to work when nothing else does (`setup`). A library from `packages/` is theirs to
 * name; a plugin's runtime code is not, because the distribution decides which plugins a build has — a bootstrap file
 * that writes one plugin's specifier ships the plugin no matter what the build ships, and cannot run in a build without
 * it. Each group fails on its own, so the line that couples one of them says which.
 */
const entry = ['apps/cli/src/main.ts'] as const
const lastKnownGood = 'apps/cli/src/lkg'
const setup = ['apps/cli/src/commands/setup.ts'] as const

/** One repository-relative source, read as the shared import scan wants it. */
const read = (root: string, name: string): Effect.Effect<SourceFile, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return { path: name, text: yield* fs.readFileString(path.join(root, name)) }
  })

/** Every source of one directory, the way a bootstrap folder groups its files. */
const directory = (root: string, folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = (yield* fs.glob('**/*.ts', { root: path.join(root, folder) })).toSorted()
    return yield* Effect.forEach(names, name => read(root, `${folder}/${name}`))
  })

/** The named files of one group. */
const named = (root: string, files: ReadonlyArray<string>) => Effect.forEach(files, name => read(root, name))

/** This checkout: the scan reads the tree that holds the test, like every other boundary check. */
const checkout = Effect.map(Effect.service(Path.Path), path => path.resolve(import.meta.dirname, '..', '..', '..'))

/** The plugin runtime imports one group writes, described for the failure message. */
const crossings = (root: string, files: Effect.Effect<ReadonlyArray<SourceFile>, unknown, FileSystem.FileSystem | Path.Path>) =>
  Effect.gen(function* () {
    const context = yield* CompositionWorkspace.context(root)
    const sources = yield* files
    return CompositionImports.cross({ files: sources, context }).map(CompositionImports.describe)
  })

describe('the bootstrap imports no plugin', () => {
  it.effect('the entry names a library or nothing: the supervisor daemon comes from a generated table', () =>
    Effect.gen(function* () {
      const root = yield* checkout
      assert.deepStrictEqual(yield* crossings(root, named(root, entry)), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('the last-known-good path names a library or nothing, so a broken build still falls back', () =>
    Effect.gen(function* () {
      const root = yield* checkout
      assert.deepStrictEqual(yield* crossings(root, directory(root, lastKnownGood)), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('`mao setup` names a library, a contract or an operation by id, never a plugin entry', () =>
    Effect.gen(function* () {
      const root = yield* checkout
      assert.deepStrictEqual(yield* crossings(root, named(root, setup)), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
