import { Effect, Schema } from 'effect'
import type { RolldownPlugin } from 'rolldown'
import { and, id, importerId, include } from 'rolldown/filter'
import type { PluginPackage } from './imports.ts'

/**
 * The release half of the plugin index (plans/work/composition-from-profiles.md §2.2 step 3), read from one build of
 * `apps/cli/src/main.ts`: which chunk carries each built-in entry the bundle embeds (`distribution-bundle.ts`), and per
 * command row of the generated loader table, the chunks and plugin packages that command loads before its own code
 * runs. `apps/cli/build.ts` writes it beside the bundle as `plugin-index.json`.
 *
 * A command whose module the bundle did not resolve, or that no chunk carries, gets an `unknown` closure: a reader falls
 * back to the full profile instead of loading a set that silently omits a plugin.
 */

/** What the index reads of one rolldown output chunk. */
export interface BuildChunk {
  readonly fileName: string
  readonly isEntry: boolean
  readonly imports: ReadonlyArray<string>
  readonly moduleIds: ReadonlyArray<string>
}

/** One row of `apps/cli/src/contributed-loaders.gen.ts`: the route a person types and the module it loads. */
interface CommandRow {
  readonly command: string
  readonly specifier: string
}

const Closure = Schema.Union([
  Schema.Struct({ status: Schema.Literal('known'), chunks: Schema.Array(Schema.String), packages: Schema.Array(Schema.String) }),
  Schema.Struct({ status: Schema.Literal('unknown'), reason: Schema.String }),
])

const ReleaseIndex = Schema.Struct({
  format: Schema.Literal('notrecode.plugin-index'),
  version: Schema.Literal(1),
  /** The built-in entry packages the bundle embeds, each with the chunk its `./builtin` module landed in. */
  entries: Schema.Array(Schema.Struct({ package: Schema.String, chunk: Schema.NullOr(Schema.String) })),
  commands: Schema.Array(Schema.Struct({ command: Schema.String, specifier: Schema.String, package: Schema.String, closure: Closure })),
})
type ReleaseIndex = typeof ReleaseIndex.Type

class UnreadableLoaderTable extends Schema.TaggedError<UnreadableLoaderTable>()('UnreadableLoaderTable', { message: Schema.String }) {}

const loaderTableFile = 'apps/cli/src/contributed-loaders.gen.ts'
const loaderRow = /^ {2}\['([^']+)', \(\) => import\('([^']+)'\)/gmu

/** The rows of the generated loader table, in table order. */
const commandsOf = (text: string): ReadonlyArray<CommandRow> =>
  Array.from(text.matchAll(loaderRow), match => ({ command: match[1] ?? '', specifier: match[2] ?? '' }))

/** Every chunk a set of chunks imports statically, the set included, sorted by file name. */
const staticClosure = <Chunk extends Pick<BuildChunk, 'fileName' | 'imports'>>(options: {
  readonly chunks: ReadonlyMap<string, Chunk>
  readonly start: ReadonlyArray<string>
}): ReadonlyArray<Chunk> => {
  const seen = new Map<string, Chunk>()
  const pending = [...options.start]
  while (pending.length > 0) {
    const name = pending.pop()
    if (name === undefined || seen.has(name)) continue
    const chunk = options.chunks.get(name)
    if (chunk === undefined) continue
    seen.set(name, chunk)
    pending.push(...chunk.imports)
  }
  return [...seen.values()].sort((left, right) => left.fileName.localeCompare(right.fileName))
}

/** The package of `@notrecode/acp/cli/acp`: `@notrecode/acp`. */
const packageOf = (specifier: string): string =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/')

/**
 * A rolldown plugin that records where the bundler resolved each dynamic import of the loader table: the bundler's own
 * answer, so the closure names the module the build shipped and not a guess from `package.json` exports.
 */
const resolutions = () => {
  const resolved = new Map<string, string>()
  const plugin: RolldownPlugin = {
    name: 'notrecode-plugin-index-command-resolutions',
    resolveId: {
      // Only the loader table's own `@notrecode` imports reach this hook: every other import of the graph stays in
      // rolldown's native resolver instead of a call into JavaScript each.
      filter: [include(and(id(/^@notrecode\//u), importerId(/contributed-loaders\.gen\.ts$/u)))],
      async handler(source, importer, extra) {
        if (extra.kind !== 'dynamic-import' || importer === undefined || !importer.replaceAll('\\', '/').endsWith(loaderTableFile)) return null
        const result = await this.resolve(source, importer, { kind: 'dynamic-import', skipSelf: true })
        if (result !== null) resolved.set(source, result.id)
        return result
      },
    },
  }
  return { plugin, resolved: resolved satisfies ReadonlyMap<string, string> }
}

/** The release index of one build: each embedded entry's chunk and each command's closure. */
const releaseIndex = (options: {
  readonly root: string
  readonly plugins: ReadonlyArray<PluginPackage>
  readonly chunks: ReadonlyArray<BuildChunk>
  readonly entries: ReadonlyArray<{ readonly package: string; readonly entryPath: string }>
  readonly commands: ReadonlyArray<CommandRow>
  readonly resolved: ReadonlyMap<string, string>
}): ReleaseIndex => {
  // Rolldown names a module with the platform's separator (`\` on Windows, importer included) and a resolution may use
  // `/`: the two spell one file two ways, so every module id is compared in its `/` form.
  const slashed = (id: string) => id.replaceAll('\\', '/')
  const root = slashed(options.root)
  // A module's plugin is its `plugins/<dir>/` prefix: keyed by directory, so each module is one lookup, once per chunk.
  const pluginByDirectory = new Map(options.plugins.map(plugin => [slashed(plugin.directory), plugin.name]))
  const pluginOf = (module: string): string | undefined => {
    const id = slashed(module)
    if (!id.startsWith(`${root}/plugins/`)) return undefined
    const directory = id
      .slice(root.length + 1)
      .split('/', 2)
      .join('/')
    return pluginByDirectory.get(directory)
  }
  const chunkPackages = new Map(options.chunks.map(chunk => [chunk.fileName, new Set(chunk.moduleIds.flatMap(module => pluginOf(module) ?? []))]))
  const packagesOf = (chunks: ReadonlyArray<BuildChunk>) => [...new Set(chunks.flatMap(chunk => [...(chunkPackages.get(chunk.fileName) ?? [])]))].sort()
  const byName = new Map(options.chunks.map(chunk => [chunk.fileName, chunk]))
  const byModule = new Map(options.chunks.flatMap(chunk => chunk.moduleIds.map(module => [slashed(module), chunk] as const)))

  const commands = options.commands.map(row => {
    const module = options.resolved.get(row.specifier)
    const home = module === undefined ? undefined : byModule.get(slashed(module))
    if (home === undefined)
      return {
        ...row,
        package: packageOf(row.specifier),
        closure: {
          status: 'unknown' as const,
          reason: module === undefined ? `the bundle did not resolve ${row.specifier}` : `no chunk carries ${module.slice(options.root.length + 1)}`,
        },
      }
    const closure = staticClosure({ chunks: byName, start: [home.fileName] })
    return {
      ...row,
      package: packageOf(row.specifier),
      closure: { status: 'known' as const, chunks: closure.map(chunk => chunk.fileName), packages: packagesOf(closure) },
    }
  })

  return {
    format: 'notrecode.plugin-index',
    version: 1,
    entries: options.entries.map(entry => ({ package: entry.package, chunk: byModule.get(slashed(entry.entryPath))?.fileName ?? null })),
    commands,
  }
}

/**
 * Check the loader table's rows against the commands the CLI registers: a generator change the row pattern no longer
 * reads fails the build instead of shipping an index with commands missing.
 */
const checkCommands = Effect.fn('plugin index commands check')(function* (options: {
  readonly rows: ReadonlyArray<CommandRow>
  readonly registered: ReadonlyArray<string>
}) {
  const read = new Set(options.rows.map(row => row.command))
  const missing = options.registered.filter(command => !read.has(command))
  if (missing.length > 0 || read.size !== options.registered.length)
    return yield* new UnreadableLoaderTable({
      message: `${loaderTableFile} has ${options.registered.length} commands but the build read ${read.size} (missing: ${missing.slice(0, 5).join(', ') || 'none'}). Update the row pattern in tooling/composition/plugin-index-build.ts to the generator's output.`,
    })

  return options.rows
})

export class PluginIndexBuild {
  static readonly ReleaseIndex = ReleaseIndex
  static readonly loaderTableFile = loaderTableFile
  static readonly commandsOf = commandsOf
  static readonly checkCommands = checkCommands
  static readonly staticClosure = staticClosure
  static readonly resolutions = resolutions
  static readonly releaseIndex = releaseIndex
}
