import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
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

/**
 * The one plugin module `notre setup` names, reviewed: the guided walk itself is the plugin manager's
 * (`@notrecode/plugin-manager/cli/setup-walk`), so `notre setup` and `notre plugins add` run one engine instead of two copies
 * of the prompts. Everything else a bootstrap file imports stays a library's or a plugin's contract, and this list is
 * where a second one would have to be argued.
 */
const reviewedSetupImports: ReadonlyArray<string> = ['@notrecode/plugin-manager/cli/setup-walk']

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

/** The `entries` record of one plugin's manifest: the modules a host may load from it by name. */
const Manifest = Schema.fromJsonString(
  Schema.Struct({ notrecode: Schema.optionalKey(Schema.Struct({ entries: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)) })) }),
)

/** Every `notrecode.entries` row the workspace's plugins declare: what the generated table must hold, and no more. */
const declaredEntries = (root: string) =>
  Effect.gen(function* () {
    const plugins = yield* CompositionWorkspace.packages(root)
    const manifests = yield* Effect.forEach(plugins, plugin => read(root, `${plugin.directory}/package.json`), { concurrency: 'unbounded' })

    return manifests.flatMap(manifest =>
      Object.entries(Schema.decodeUnknownSync(Manifest)(manifest.text).notrecode?.entries ?? {}).map(([name, module]) => ({
        file: manifest.path,
        name,
        module,
      })),
    )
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

  it.effect('`notre setup` names a library, a contract or its one reviewed walk module, never a plugin entry', () =>
    Effect.gen(function* () {
      const root = yield* checkout
      const found = yield* crossings(root, named(root, setup))
      assert.deepStrictEqual(
        found.filter(
          crossing => !reviewedSetupImports.some(specifier => crossing.startsWith('apps/cli/src/commands/setup.ts') && crossing.includes(specifier)),
        ),
        [],
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('the entries table', () => {
  it.effect('is generated from the manifests: one row per declared entry, each the module its plugin exports', () =>
    Effect.gen(function* () {
      const root = yield* checkout
      const { contributedEntries } = yield* Effect.promise(() => import('../src/contributed-entries.gen.ts'))
      const declared = yield* declaredEntries(root)
      assert.isTrue(declared.length > 0, 'a plugin declares an entry (processes declares its supervisor daemon)')
      assert.deepStrictEqual([...contributedEntries.keys()].toSorted(), declared.map(entry => entry.name).toSorted())
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
