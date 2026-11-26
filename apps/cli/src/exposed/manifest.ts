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
  /**
   * The built-in entries a one-shot query boots (`./narrow.ts`): those of every plugin in its plan and its formatter's,
   * and the core. Absent: every enabled entry. Only a current manifest's list carries it (`load`).
   */
  builtins: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type ExposedOperation = typeof ExposedOperation.Type

const Manifest = Schema.Struct({
  /**
   * Bumped when a built-in's exposure changes shape in a dev checkout (its own source is not in the signature): every
   * cached manifest then reads as stale once. 5: `agentPresets.set` takes `preset` as a positional string. 6: the
   * built-in entries a query boots. 7: the web-app access-request family.
   */
  format: Schema.Literal(7),
  key: Schema.String,
  /** The kernel generation identity the list was read from. */
  generation: Schema.String,
  operations: Schema.Array(ExposedOperation),
})
type Manifest = typeof Manifest.Type

const ManifestJson = Schema.fromJsonString(Manifest)

/** The two fields a refresh compares, decoded without the 271 operations' `Schema.Json` inputs. */
const ManifestStamp = Schema.fromJsonString(Schema.Struct({ format: Schema.Literal(7), key: Schema.String, generation: Schema.String }))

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

/** Booted by every narrowed boot: `runs` recovers stranded runs at boot, `plugin-manager` answers what is loaded. */
const alwaysBooted = ['runs', 'plugin-manager']

/**
 * Entries whose queries describe the generation itself: what is loaded (`plugins.*`, onboarding), the exposure catalog
 * (`tools.*`) and the operation options compositions read from the registry. Narrowed, they would describe the narrowed
 * set. The registry's own queries (`operations.*`, `runtime.info`) belong to no entry and never narrow either.
 */
const describesRuntime = ['plugin-manager', 'mcp', 'compositions']

/**
 * Each operation's built-in entries: the entry of every plugin in its plan (impl winner, shadowed, wrappers, guards,
 * observers, skipped), read from the runtime's entry → plugins map. An entry defining an operation `explain` cannot plan
 * without an input (`leftovers.scan`, `activity.scan`: keyed by kind) is open: who contributes to it is unknown, and a
 * fan-out over it reports a missing contributor as unavailable instead of failing. `bootOf` is `undefined` for an
 * operation that never narrows; all of it is `undefined` without the map (a runtime the CLI did not compose).
 */
const bootPlansOf = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const { PluginControl } = yield* Effect.promise(() => import('@maocode/runtime'))
    const control = yield* Effect.serviceOption(PluginControl)
    if (Option.isNone(control)) return undefined
    const active = yield* control.value.active
    const entryOf = new Map(Object.entries(active.members).flatMap(([entry, plugins]) => plugins.map(plugin => [plugin, entry] as const)))
    const explained = yield* Effect.forEach(yield* kernel.operations, operation =>
      Effect.map(Effect.option(kernel.explain(operation)), plan => ({ id: operation.id, plan })),
    )
    const unplanned = explained.filter(each => Option.isNone(each.plan)).map(each => each.id)
    const plans = new Map(
      explained.flatMap(each => {
        if (Option.isNone(each.plan)) return []
        const contributions = [
          each.plan.value.impl.winner,
          ...each.plan.value.impl.shadowed.map(shadowed => shadowed.contribution),
          ...each.plan.value.steps.map(step => step.contribution),
          ...each.plan.value.skipped.map(skipped => skipped.contribution),
        ]
        return [[each.id, new Set(contributions.flatMap(contribution => entryOf.get(pluginOf(contribution)) ?? []))] as const]
      }),
    )
    // An unplanned operation has no winner to name its entry: the entry whose plugins define it does.
    const config = yield* control.value.read
    const definers = yield* Effect.forEach(
      control.value.catalog.filter(entry => active.builtin.includes(entry.id)),
      entry =>
        Effect.map(entry.resolve(config.plugins.builtin[entry.id]?.config ?? {}), plugins => ({
          id: entry.id,
          defines: plugins.flatMap(plugin => (plugin.operations ?? []).map(operation => operation.id)),
        })),
    )
    const open = new Set(definers.filter(entry => entry.defines.some(id => unplanned.includes(id))).map(entry => entry.id))
    return {
      bootOf: (operation: string, formatter: string | undefined) => {
        const own = [operation, ...(formatter === undefined ? [] : [formatter])].map(id => plans.get(id))
        const entries = new Set(own.flatMap(each => [...(each ?? [])]))
        if (own.includes(undefined) || entries.size === 0) return undefined
        if ([...entries].some(entry => open.has(entry) || describesRuntime.includes(entry))) return undefined
        return [...new Set([...entries, ...alwaysBooted])].sort()
      },
    }
  }).pipe(Effect.orElseSucceed(() => undefined))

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
    const plans = yield* bootPlansOf(kernel)
    const builtinsOf = (tool: (typeof catalog.tools)[number]) => {
      const builtins = tool.kind === 'query' ? plans?.bootOf(tool.operation, tool.render?._tag === 'Formatter' ? tool.render.operation : undefined) : undefined
      return builtins === undefined ? {} : { builtins }
    }
    const manifest: Manifest = {
      format: 7,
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
          ...builtinsOf(tool),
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

/** A list not known to be current names no boot set: its plans may have changed since, so the call boots everything. */
const unnarrowed = (operations: ReadonlyArray<ExposedOperation>) => operations.map(({ builtins: _, ...operation }): ExposedOperation => operation)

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
    if (options.mode === 'cached') return unnarrowed(operations)
    const key = yield* signature(where)
    if (Option.isSome(cached) && cached.value.key === key) return operations
    return yield* options.boot(write).pipe(Effect.orElseSucceed(() => unnarrowed(operations)))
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
