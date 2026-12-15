import { Effect, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { RolldownPlugin } from 'rolldown'
import { and, id, importerId, include } from 'rolldown/filter'
import type { PluginPackage } from './imports.ts'

/**
 * The forge manifest (`dist/forge.json`), chunk 4 of plans/work/composition.md: what one build of `apps/cli/src/main.ts`
 * shipped, read from the bundler's own output rather than from the sources. It records the distribution the build was
 * generated from (by content hash), the entry and the static closure a bare `notre` evaluates, every lazy chunk with its
 * hash and the plugin packages it carries, and — per command row of the generated loader table — the chunks and plugin
 * packages that command loads before its own code runs.
 *
 * A command whose module the bundle did not resolve, or that no chunk carries, gets an `unknown` closure: a reader falls
 * back to the full profile instead of loading a set that silently omits a plugin.
 */

/** What the forge reads of one rolldown output chunk. */
export interface ForgeChunk {
  readonly fileName: string
  readonly code: string
  readonly isEntry: boolean
  readonly imports: ReadonlyArray<string>
  readonly dynamicImports: ReadonlyArray<string>
  readonly moduleIds: ReadonlyArray<string>
}

/** One row of `apps/cli/src/contributed-loaders.gen.ts`: the route a person types and the module it loads. */
interface CommandRow {
  readonly command: string
  readonly specifier: string
}

const Closure = Schema.Union([
  Schema.Struct({
    status: Schema.Literal('known'),
    chunks: Schema.Array(Schema.String),
    bytes: Schema.Number,
    packages: Schema.Array(Schema.String),
  }),
  Schema.Struct({ status: Schema.Literal('unknown'), reason: Schema.String }),
])

const Totals = Schema.Struct({ chunks: Schema.Number, modules: Schema.Number, bytes: Schema.Number })

const Manifest = Schema.Struct({
  format: Schema.Literal('notrecode.forge'),
  version: Schema.Literal(1),
  /** sha256 over the distribution's hash and every chunk's name and hash: equal fingerprints, byte-identical builds. */
  fingerprint: Schema.String,
  distribution: Schema.Struct({
    file: Schema.String,
    sha256: Schema.String,
    packages: Schema.Array(Schema.String),
    /** The default profile's name: the profile every boot starts from. */
    profile: Schema.String,
    /** The default profile's built-in ids, in boot order. */
    builtins: Schema.Array(Schema.String),
  }),
  entry: Schema.Struct({ file: Schema.String, bytes: Schema.Number, sha256: Schema.String, modules: Schema.Number, eager: Totals }),
  lazy: Totals,
  release: Totals,
  chunks: Schema.Array(
    Schema.Struct({
      file: Schema.String,
      bytes: Schema.Number,
      sha256: Schema.String,
      modules: Schema.Number,
      imports: Schema.Array(Schema.String),
      dynamicImports: Schema.Array(Schema.String),
      packages: Schema.Array(Schema.String),
    }),
  ),
  commands: Schema.Array(Schema.Struct({ command: Schema.String, specifier: Schema.String, package: Schema.String, closure: Closure })),
})
type Manifest = typeof Manifest.Type

/** What the forge reads of the distribution's `notrecode.profile`: its name and the built-in ids its config names. */
const DefaultProfile = Schema.Struct({
  name: Schema.String,
  config: Schema.optionalKey(
    Schema.Struct({ plugins: Schema.optionalKey(Schema.Struct({ builtin: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)) })) }),
  ),
})

class UnreadableDistribution extends Schema.TaggedError<UnreadableDistribution>()('UnreadableDistribution', { message: Schema.String }) {}

class UnreadableLoaderTable extends Schema.TaggedError<UnreadableLoaderTable>()('UnreadableLoaderTable', { message: Schema.String }) {}

const loaderTableFile = 'apps/cli/src/contributed-loaders.gen.ts'
const loaderRow = /^ {2}\['([^']+)', \(\) => import\('([^']+)'\)/gmu

/** The rows of the generated loader table, in table order. */
const commandsOf = (text: string): ReadonlyArray<CommandRow> =>
  Array.from(text.matchAll(loaderRow), match => ({ command: match[1] ?? '', specifier: match[2] ?? '' }))

/** Every chunk a set of chunks imports statically, the set included, sorted by file name. */
const staticClosure = <Chunk extends Pick<ForgeChunk, 'fileName' | 'imports'>>(options: {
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
    name: 'notrecode-forge-command-resolutions',
    resolveId: {
      // Only the loader table's own `@notrecode` imports reach this hook: every other import of the graph stays in
      // rolldown's native resolver instead of a call into JavaScript each.
      filter: [include(and(id(/^@notrecode\//u), importerId(/contributed-loaders\.gen\.ts$/u)))],
      async handler(source, importer, extra) {
        // Rolldown hands the importer with the platform's separator (`\` on Windows).
        if (extra.kind !== 'dynamic-import' || importer === undefined || !importer.replaceAll('\\', '/').endsWith(loaderTableFile)) return null
        const result = await this.resolve(source, importer, { kind: 'dynamic-import', skipSelf: true })
        if (result !== null) resolved.set(source, result.id)
        return result
      },
    },
  }
  return { plugin, resolved: resolved satisfies ReadonlyMap<string, string> }
}

const manifest = Effect.fn('forge manifest')(function* (options: {
  readonly root: string
  readonly distribution: { readonly file: string; readonly text: string; readonly packages: ReadonlyArray<string>; readonly profile: Schema.Json }
  readonly plugins: ReadonlyArray<PluginPackage>
  readonly chunks: ReadonlyArray<ForgeChunk>
  readonly commands: ReadonlyArray<CommandRow>
  readonly resolved: ReadonlyMap<string, string>
}) {
  const digest = yield* Digest.Digest
  const encoder = new TextEncoder()
  const sha256 = (text: string) => digest.digestHex(Digest.sha256, encoder.encode(text))

  // Rolldown names a module with the platform's separator and a resolution may use `/`: on Windows the two spell one
  // file two ways, so every module id is compared in its `/` form.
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
  const packagesOf = (chunks: ReadonlyArray<ForgeChunk>) => [...new Set(chunks.flatMap(chunk => [...(chunkPackages.get(chunk.fileName) ?? [])]))].sort()

  const rows = yield* Effect.forEach(
    options.chunks,
    chunk => {
      const bytes = encoder.encode(chunk.code)
      return Effect.map(digest.digestHex(Digest.sha256, bytes), hash => ({ chunk, bytes: bytes.length, sha256: hash }))
    },
    { concurrency: 'unbounded' },
  )
  const byName = new Map(options.chunks.map(chunk => [chunk.fileName, chunk]))
  const byModule = new Map(options.chunks.flatMap(chunk => chunk.moduleIds.map(module => [slashed(module), chunk] as const)))
  const bytesOf = new Map(rows.map(row => [row.chunk.fileName, row.bytes]))
  const totals = (chunks: ReadonlyArray<ForgeChunk>) => ({
    chunks: chunks.length,
    modules: chunks.reduce((total, chunk) => total + chunk.moduleIds.length, 0),
    bytes: chunks.reduce((total, chunk) => total + (bytesOf.get(chunk.fileName) ?? 0), 0),
  })

  const entry = rows.find(row => row.chunk.isEntry) ?? rows[0]
  const eager = staticClosure({ chunks: byName, start: entry === undefined ? [] : [entry.chunk.fileName] })
  const eagerNames = new Set(eager.map(chunk => chunk.fileName))
  const distributionHash = yield* sha256(options.distribution.text)
  const profile = yield* Schema.decodeUnknownEffect(DefaultProfile)(options.distribution.profile).pipe(
    Effect.mapError(() => new UnreadableDistribution({ message: `${options.distribution.file}'s profile has no name: name the default profile it ships.` })),
  )
  const builtins = Object.keys(profile.config?.plugins?.builtin ?? {})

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
      closure: { status: 'known' as const, chunks: closure.map(chunk => chunk.fileName), bytes: totals(closure).bytes, packages: packagesOf(closure) },
    }
  })

  const sortedRows = rows.toSorted((left, right) => left.chunk.fileName.localeCompare(right.chunk.fileName))
  const fingerprint = yield* sha256(JSON.stringify([distributionHash, ...sortedRows.map(row => [row.chunk.fileName, row.sha256])]))

  return {
    format: 'notrecode.forge',
    version: 1,
    fingerprint,
    distribution: { file: options.distribution.file, sha256: distributionHash, packages: [...options.distribution.packages], profile: profile.name, builtins },
    entry: {
      file: entry?.chunk.fileName ?? '',
      bytes: entry?.bytes ?? 0,
      sha256: entry?.sha256 ?? '',
      modules: entry?.chunk.moduleIds.length ?? 0,
      eager: totals(eager),
    },
    lazy: totals(options.chunks.filter(chunk => !eagerNames.has(chunk.fileName))),
    release: totals(options.chunks),
    chunks: sortedRows.map(row => ({
      file: row.chunk.fileName,
      bytes: row.bytes,
      sha256: row.sha256,
      modules: row.chunk.moduleIds.length,
      imports: [...row.chunk.imports],
      dynamicImports: [...row.chunk.dynamicImports],
      packages: packagesOf([row.chunk]),
    })),
    commands,
  } satisfies Manifest
})

/**
 * Check the loader table's rows against the commands the CLI registers: a generator change the row pattern no longer
 * reads fails the build instead of shipping a manifest with commands missing.
 */
const checkCommands = Effect.fn('forge commands check')(function* (options: {
  readonly rows: ReadonlyArray<CommandRow>
  readonly registered: ReadonlyArray<string>
}) {
  const read = new Set(options.rows.map(row => row.command))
  const missing = options.registered.filter(command => !read.has(command))
  if (missing.length > 0 || read.size !== options.registered.length)
    return yield* new UnreadableLoaderTable({
      message: `${loaderTableFile} has ${options.registered.length} commands but the forge read ${read.size} (missing: ${missing.slice(0, 5).join(', ') || 'none'}). Update the row pattern in tooling/composition/forge.ts to the generator's output.`,
    })
  return options.rows
})

export class CompositionForge {
  static readonly Manifest = Manifest
  static readonly loaderTableFile = loaderTableFile
  static readonly commandsOf = commandsOf
  static readonly checkCommands = checkCommands
  static readonly staticClosure = staticClosure
  static readonly resolutions = resolutions
  static readonly manifest = manifest
}
