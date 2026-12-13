import { Effect, FileSystem, Path, Schema } from 'effect'
import { type CrossPluginImport, PluginImports, type PluginPackage, type SourceFile } from './imports.ts'

/** The `exports` field a plugin manifest carries: a single entry path, or one entry per specifier. */
const ExportsField = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Json)])
type ExportsField = typeof ExportsField.Type

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    exports: Schema.optionalKey(ExportsField),
  }),
)

/**
 * The directories a plugin source is never under: its tests (a test drives another plugin's real implementation on
 * purpose), its dependencies, and its build products. Walking them would also follow the workspace symlinks pnpm makes.
 */
const skipped = new Set(['node_modules', 'test', 'dist'])

/** Every `.ts`/`.tsx` file under `directory`, named relative to it, never descending into a skipped directory. */
const sourceNames = (directory: string, prefix = ''): Effect.Effect<ReadonlyArray<string>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const entries = yield* fs.readDirectoryEntries(directory)
    const found = yield* Effect.forEach(entries, entry =>
      Effect.gen(function* () {
        const name = `${prefix}${entry.name}`
        // Dot directories (.runtime, .tmp, .cache) hold what tests and tools write at run time, never plugin sources;
        // a test running beside this walk deletes them under it (the lander runs its gates in parallel).
        if (entry.type === 'Directory')
          return skipped.has(entry.name) || entry.name.startsWith('.') ? [] : yield* sourceNames(`${directory}/${entry.name}`, `${name}/`)

        if (entry.type !== 'File') return []
        return name.endsWith('.ts') || name.endsWith('.tsx') ? [name] : []
      }),
    )

    return found.flat()
  })

/**
 * The specifiers one plugin's `exports` map publishes: `@notrecode/x` for `.`, `@notrecode/x/contracts` for `./contracts`.
 * A string exports field publishes the package name only, like `exports: "./src/index.ts"`.
 */
const specifiersIn = (options: { readonly name: string; readonly exports: ExportsField | undefined }): ReadonlySet<string> => {
  if (options.exports === undefined) return new Set()
  if (typeof options.exports === 'string') return new Set([options.name])
  return new Set(Object.keys(options.exports).flatMap(key => (key === '.' ? [options.name] : key.startsWith('./') ? [`${options.name}/${key.slice(2)}`] : [])))
}

/** Every plugin package of the workspace: its directory, its name, and the specifiers its exports map publishes. */
const pluginPackages = (root: string): Effect.Effect<ReadonlyArray<PluginPackage>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directories = yield* fs.readDirectory(path.join(root, 'plugins'))
    const packages = yield* Effect.forEach(
      directories,
      directory =>
        Effect.gen(function* () {
          const file = path.join(root, 'plugins', directory, 'package.json')
          if (!(yield* fs.exists(file))) return undefined
          const manifest = yield* fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Manifest)))

          return {
            directory: `plugins/${directory}`,
            name: manifest.name,
            specifiers: specifiersIn({ name: manifest.name, exports: manifest.exports }),
          } satisfies PluginPackage
        }),
      { concurrency: 'inherit' },
    )

    return packages.filter((entry): entry is PluginPackage => entry !== undefined)
  })

/** Every TypeScript source of every plugin, except its tests: a test drives the real implementation on purpose. */
const pluginSources = (root: string): Effect.Effect<ReadonlyArray<SourceFile>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directories = yield* fs.readDirectory(path.join(root, 'plugins'))
    const files = yield* Effect.forEach(
      directories,
      directory => Effect.map(sourceNames(path.join(root, 'plugins', directory)), names => names.map(name => `plugins/${directory}/${name}`)),
      { concurrency: 'inherit' },
    )
    return yield* Effect.forEach(
      files.flat().toSorted(),
      file => Effect.map(fs.readFileString(path.join(root, file)), text => ({ path: file, text }) satisfies SourceFile),
      { concurrency: 'inherit' },
    )
  })

/** Every import in the workspace's plugin sources that reaches into another plugin's files. */
const crossings = (root: string): Effect.Effect<ReadonlyArray<CrossPluginImport>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const [files, plugins] = yield* Effect.all([pluginSources(root), pluginPackages(root)], { concurrency: 'inherit' })

    return PluginImports.cross({ files, plugins })
  })

/** The workspace as this check reads it: every plugin package, every plugin source, and what crosses between them. */
export class PluginWorkspace {
  static readonly specifiers = specifiersIn
  static readonly packages = pluginPackages
  static readonly sources = pluginSources
  static readonly crossings = crossings
}
