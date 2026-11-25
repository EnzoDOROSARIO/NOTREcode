import type { KernelShape } from '@maocode/kernel'
import { CliNaming } from '@maocode/mcp/cli-naming'
import { RenderSpec } from '@maocode/mcp/render'
import { Config, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { projectPath } from '../project.ts'

/**
 * The exposed operations `mao` turns into commands, cached per project under the installation home so `--help` and
 * completion never boot plugins. The cache is keyed by a stat signature of everything that decides what is exposed
 * (config files, trust, the plugin lock, plugin directories, the CLI build); a mismatch means stale.
 */
export const ExposedOperation = Schema.Struct({
  operation: Schema.String,
  kind: Schema.Literals(['query', 'mutation']),
  title: Schema.optionalKey(Schema.String),
  description: Schema.String,
  readOnly: Schema.Boolean,
  destructive: Schema.Boolean,
  inputSchema: Schema.Json,
  /** The exposure's text rendering (`@maocode/mcp/render`); omitted prints pretty JSON. */
  render: Schema.optionalKey(RenderSpec),
  /** The exposure's command-line spelling: path, aliases, flag names, positional arguments. */
  cli: Schema.optionalKey(CliNaming),
  /** Input field → the exposed list (and rows path) that completes it. */
  complete: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ list: Schema.String, rows: Schema.optionalKey(Schema.String) }))),
  /** The plugin that serves it (`plugins.list`); only built-in plugins may name commands outside their own group. */
  origin: Schema.optionalKey(Schema.Struct({ plugin: Schema.String, kind: Schema.Literals(['builtin', 'installed', 'hot']) })),
})
export type ExposedOperation = typeof ExposedOperation.Type

const Manifest = Schema.Struct({
  /**
   * Bumped when a built-in's exposure changes shape in a dev checkout (its own source is not in the signature): every
   * cached manifest then reads as stale once. 5: `agentPresets.set` takes `preset` as a positional string.
   */
  format: Schema.Literal(5),
  key: Schema.String,
  /** The kernel generation identity the list was read from. */
  generation: Schema.String,
  operations: Schema.Array(ExposedOperation),
})
type Manifest = typeof Manifest.Type

const ManifestJson = Schema.fromJsonString(Manifest)

/** The two fields a refresh compares, decoded without the 271 operations' `Schema.Json` inputs. */
const ManifestStamp = Schema.fromJsonString(Schema.Struct({ format: Schema.Literal(5), key: Schema.String, generation: Schema.String }))

/**
 * One file per project: the same installation exposes different operations where a project adds plugins. The home is
 * resolved like `runtimePaths` does (and like the LKG store), without importing the runtime: `--help` must stay cheap.
 */
const locate = Effect.gen(function* () {
  const path = yield* Path.Path
  const explicit = yield* Config.option(Config.String('MAOCODE_HOME'))
  const userHome = yield* Config.option(Config.String('HOME'))
  const home = Option.isSome(explicit)
    ? path.resolve(explicit.value)
    : path.join(
        Option.getOrElse(userHome, () => '.'),
        '.maocode',
      )
  const project = yield* projectPath
  // FNV-1a: a short stable file name per project path.
  const hash = [...project].reduce((acc, char) => Math.imul(acc ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0, 0x811c9dc5)
  return {
    home,
    project,
    file: path.join(home, 'cache', 'cli-commands', `${hash.toString(16).padStart(8, '0')}.json`),
  }
})

/**
 * What decides the exposed set, as `path:mtime:size` entries: a changed config, trust decision, lockfile, plugin file or
 * CLI build changes the key. Only stats and directory listings, never a parse, so checking costs a few syscalls.
 */
const signature = (where: { readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const stamp = (file: string) =>
      fs.stat(file).pipe(
        Effect.map(
          info =>
            `${file}:${Option.getOrElse(
              Option.map(info.mtime, date => date.getTime()),
              () => 0,
            )}:${String(info.size)}`,
        ),
        Effect.orElseSucceed(() => `${file}:-`),
      )
    const listing = (directory: string) =>
      fs.readDirectory(directory).pipe(
        Effect.flatMap(names =>
          Effect.forEach(names.filter(name => !name.startsWith('.')).sort(), name => stamp(path.join(directory, name)), { concurrency: 16 }),
        ),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )
    const self = yield* path.fromFileUrl(new URL(import.meta.url)).pipe(Effect.orElseSucceed(() => ''))
    // The built-in exposure catalog (and its renderings) ships in the MCP plugin: a new build there changes the key too.
    // A bundled CLI inlines the plugin and cannot resolve it (resolving throws): there its own file, `self`, is the build.
    const catalog = yield* Effect.try(() => new URL(import.meta.resolve('@maocode/mcp/render'))).pipe(
      Effect.flatMap(url => path.fromFileUrl(url)),
      Effect.map(file => path.dirname(file)),
      Effect.orElseSucceed(() => ''),
    )
    const files = yield* Effect.forEach(
      [
        self,
        path.join(where.home, 'config.json'),
        path.join(where.home, 'trust.json'),
        path.join(where.home, 'plugins.lock.json'),
        path.join(where.project, '.maocode', 'config.json'),
      ],
      stamp,
      { concurrency: 'unbounded' },
    )
    // A user profile switches built-ins on or off, so the profiles and the one this invocation asks for change the set too.
    const directories = yield* Effect.forEach(
      [
        catalog,
        path.join(where.home, 'plugins'),
        path.join(where.project, '.maocode', 'plugins'),
        path.join(where.home, 'profiles'),
        path.join(where.project, '.maocode', 'profiles'),
      ],
      listing,
      { concurrency: 'unbounded' },
    )
    const profile = Option.getOrElse(yield* Config.option(Config.String('MAOCODE_PROFILE')).pipe(Effect.orElseSucceed(() => Option.none())), () => '')
    return [...files, ...directories.flat(), `profile:${profile}`].join('\n')
  })

const read = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file)
    return yield* Schema.decodeUnknownEffect(ManifestJson)(text)
  }).pipe(Effect.option)

const PluginKinds = Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.Literals(['builtin', 'installed', 'hot']) }))
type Origin = { readonly plugin: string; readonly kind: 'builtin' | 'installed' | 'hot' }

const pluginOf = (contribution: string) => contribution.slice(0, contribution.lastIndexOf('/'))

/**
 * Operation id → the plugin it belongs to, for the clash policy. An operation any built-in plugin implements is built
 * in, even while a plugin file replaces its implementation (a hot `threads.list` override keeps `mao threads list`);
 * otherwise it belongs to the plugin whose implementation wins. Without the plugin manager (`plugins.list`), or for an
 * operation `explain` cannot plan without an input, nothing is recorded and it counts as built in.
 */
const originsOf = (options: { readonly kernel: KernelShape; readonly operations: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const kinds = new Map(
      (yield* options.kernel.invokeEncoded('plugins.list', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PluginKinds)))).map(
        plugin => [plugin.id, plugin.kind] as const,
      ),
    )
    const entries = yield* Effect.forEach(options.operations, id =>
      Effect.gen(function* () {
        const operation = yield* options.kernel.operation(id)
        const plan = yield* options.kernel.explain(operation)
        const plugins = [plan.impl.winner, ...plan.impl.shadowed.map(each => each.contribution)].map(pluginOf)
        const builtIn = plugins.find(plugin => kinds.get(plugin) === 'builtin')
        const winner = plugins[0] ?? ''
        const origin: Origin = { plugin: builtIn ?? winner, kind: builtIn === undefined ? (kinds.get(winner) ?? 'builtin') : 'builtin' }
        return [[id, origin] as const]
      }).pipe(Effect.orElseSucceed(() => [])),
    )
    return new Map(entries.flat())
  }).pipe(Effect.orElseSucceed(() => new Map<string, Origin>()))

/** `tools.list` in this kernel, written as the manifest for the signature computed now. */
const write = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { toolsList } = yield* Effect.promise(() => import('@maocode/mcp/contracts'))
    const where = yield* locate
    const key = yield* signature(where)
    const generation = yield* kernel.generation
    const catalog = yield* kernel.invoke(toolsList, {})
    const origins = yield* originsOf({ kernel, operations: catalog.tools.map(tool => tool.operation) })
    const manifest: Manifest = {
      format: 5,
      key,
      generation: generation.identity,
      operations: catalog.tools.map(tool => {
        const origin = origins.get(tool.operation)
        return {
          operation: tool.operation,
          kind: tool.kind,
          ...(tool.title === undefined ? {} : { title: tool.title }),
          description: tool.description,
          readOnly: tool.readOnly,
          destructive: tool.destructive,
          inputSchema: tool.inputSchema,
          ...(tool.render === undefined ? {} : { render: tool.render }),
          ...(tool.cli === undefined ? {} : { cli: tool.cli }),
          ...(tool.complete === undefined ? {} : { complete: tool.complete }),
          ...(origin === undefined ? {} : { origin }),
        }
      }),
    }
    yield* fs.makeDirectory(path.dirname(where.file), { recursive: true })
    // Write then rename: a concurrent `mao --help` reads the old manifest or the new one, never half of one.
    const temporary = `${where.file}.${generation.id}-${Math.random().toString(36).slice(2)}.tmp`
    yield* fs.writeFileString(temporary, yield* Schema.encodeEffect(ManifestJson)(manifest))
    yield* fs.rename(temporary, where.file)
    return manifest.operations
  }).pipe(Effect.withSpan('cli manifest write'))

/**
 * `cached`: whatever the manifest holds, stale or not (commands that do not need the generated table to be current).
 * `fresh`: a stale or missing manifest is rebuilt by booting the runtime (`boot`), then used. A boot that fails leaves
 * the stale list, so `--help` still works on a broken installation.
 */
const load = <E, R>(options: {
  readonly mode: 'cached' | 'fresh'
  readonly boot: (refresh: typeof write) => Effect.Effect<ReadonlyArray<ExposedOperation>, E, R>
}) =>
  Effect.gen(function* () {
    const where = yield* locate
    const cached = yield* read(where.file)
    const operations = Option.match(cached, { onNone: (): ReadonlyArray<ExposedOperation> => [], onSome: manifest => manifest.operations })
    if (options.mode === 'cached') return operations
    const key = yield* signature(where)
    if (Option.isSome(cached) && cached.value.key === key) return operations
    return yield* options.boot(write).pipe(Effect.orElseSucceed(() => operations))
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<ExposedOperation> => []))

/** The manifest as it is on disk, and whether it is current: `mao ops exposed`. */
const inspect = Effect.gen(function* () {
  const where = yield* locate
  const cached = yield* read(where.file)
  const key = yield* signature(where)
  return {
    file: where.file,
    fresh: Option.isSome(cached) && cached.value.key === key,
    operations: Option.match(cached, { onNone: (): ReadonlyArray<ExposedOperation> => [], onSome: manifest => manifest.operations }),
  }
})

/**
 * `write` unless the manifest on disk was written for this signature and this generation: a REPL boot then builds
 * nothing, and a hot reload only pays for the new list.
 */
const refresh = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const where = yield* locate
    const generation = yield* kernel.generation
    const stamp = yield* Effect.option(Effect.flatMap(fs.readFileString(where.file), Schema.decodeUnknownEffect(ManifestStamp)))
    if (Option.isSome(stamp) && stamp.value.generation === generation.identity && stamp.value.key === (yield* signature(where))) return
    yield* write(kernel)
  }).pipe(Effect.withSpan('cli manifest refresh'))

/**
 * Long-running runtimes (`mao serve`, the REPL) refresh the manifest on every generation, so a hot reload that adds or
 * removes an exposed operation shows up in the next `mao --help` without a second boot.
 */
const follow = (kernel: KernelShape) =>
  kernel.generations.pipe(
    Stream.runForEach(() =>
      refresh(kernel).pipe(Effect.catchCause(cause => Effect.logDebug('the CLI command manifest was not rewritten; the next `mao --help` rebuilds it', cause))),
    ),
  )

export const exposedManifest = { load, write, refresh, follow, inspect }
