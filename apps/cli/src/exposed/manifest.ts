import type { KernelShape, PlanExplanation } from '@maocode/kernel'
import { CliNaming } from '@maocode/mcp/cli-naming'
import { kebab } from '@maocode/mcp/kebab'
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

/** What this installation says about one plugin id: installed and off, installed and on, a built-in of this build that is off, or nothing. */
type PluginState = 'absent' | 'enabled' | 'disabled' | 'builtin-off'

/** One plugin's config entry: its switch, and, for a built-in, the config its `enabledWhen` reads. */
const PluginEntry = Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean), config: Schema.optionalKey(Schema.Json) })

/** `plugins.installed.<id>`, `plugins.builtin.<id>` and `plugins.lock.json`'s `plugins.<id>`: what an install records, without a boot. */
const InstalledConfig = Schema.Struct({
  plugins: Schema.optionalKey(
    Schema.Struct({
      installed: Schema.optionalKey(Schema.Record(Schema.String, PluginEntry)),
      builtin: Schema.optionalKey(Schema.Record(Schema.String, PluginEntry)),
    }),
  ),
})
const PluginLock = Schema.Struct({ plugins: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) })

const readJson = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file)
  }).pipe(Effect.option)

/**
 * The config layers that can install or switch a plugin, project last: a project entry overrides the installation's, and
 * the profile this invocation asks for (`MAOCODE_PROFILE`) layers over both, its project copy last, as the runtime does.
 */
const installedConfigs = (where: { readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const profile = Option.getOrElse(yield* Config.option(Config.String('MAOCODE_PROFILE')).pipe(Effect.orElseSucceed(() => Option.none())), () => '')
    const layers = [
      path.join(where.home, 'config.json'),
      path.join(where.project, '.maocode', 'config.json'),
      ...(profile === '' ? [] : [path.join(where.home, 'profiles', `${profile}.json`), path.join(where.project, '.maocode', 'profiles', `${profile}.json`)]),
    ]
    return yield* Effect.forEach(layers, file =>
      readJson(file).pipe(
        Effect.map(text =>
          Option.isSome(text) ? Schema.decodeUnknownOption(Schema.fromJsonString(InstalledConfig))(text.value) : Option.none<typeof InstalledConfig.Type>(),
        ),
      ),
    )
  })

/** The switches this installation records for one built-in, both config layers and the profile's, project last. */
const builtinSettings = (id: string, layers: ReadonlyArray<Option.Option<typeof InstalledConfig.Type>>): typeof PluginEntry.Type => {
  let settings: typeof PluginEntry.Type = {}
  for (const layer of layers) {
    if (Option.isNone(layer)) continue
    const entry = layer.value.plugins?.builtin?.[id]
    if (entry !== undefined) settings = { ...settings, ...entry }
  }
  return settings
}

/**
 * Whether `id` is a built-in of this build that is off: a switch this installation records for it first, else the default
 * of the entry this build declares (`isBuiltinEnabled`, the boot's own decision). A recorded switch answers alone, which is
 * how a built-in the CLI profile composes is named without loading it; the rest is the runtime's catalogue, read as data.
 * An entry that is on, or an id nothing declares, answers `absent`, so the caller keeps its generic line.
 */
const builtinPluginState = (options: {
  readonly id: string
  readonly settings: typeof PluginEntry.Type
}): Effect.Effect<'absent' | 'enabled' | 'builtin-off'> =>
  Effect.gen(function* () {
    // A recorded switch is the whole answer: on means a missing command is a load failure, off is this build's entry
    // turned off, which no reinstall fixes.
    if (options.settings.enabled !== undefined) return options.settings.enabled ? ('enabled' as const) : ('builtin-off' as const)
    const runtime = yield* Effect.promise(() => import('@maocode/runtime'))
    const entry = runtime.builtinPlugins.find(each => each.id === options.id)
    if (entry === undefined) return 'absent' as const
    return runtime.isBuiltinEnabled(entry, { plugins: { builtin: { [options.id]: options.settings } } }) ? ('absent' as const) : ('builtin-off' as const)
  })

/**
 * What this installation says about one plugin id, as the files and this build's declarations say it: `disabled`
 * (installed and switched off), `enabled` (installed and on, so a missing command is a load failure), `builtin-off` (a
 * built-in of this build, off) or `absent`. Read, never booted: a command a turned-off plugin used to add is refused
 * before any runtime exists.
 */
const pluginState = (id: string): Effect.Effect<PluginState, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const where = yield* locate
    const path = yield* Path.Path
    const layers = yield* installedConfigs(where)
    const lockText = yield* readJson(path.join(where.home, 'plugins.lock.json'))
    const locked =
      Option.isSome(lockText) &&
      Option.match(Schema.decodeUnknownOption(Schema.fromJsonString(PluginLock))(lockText.value), {
        onNone: () => false,
        onSome: lock => lock.plugins?.[id] !== undefined,
      })
    let state: 'absent' | 'disabled' | 'enabled' = locked ? 'enabled' : 'absent'
    for (const layer of layers) {
      if (Option.isNone(layer)) continue
      const entry = layer.value.plugins?.installed?.[id]
      if (entry !== undefined) state = entry.enabled === false ? 'disabled' : 'enabled'
    }
    if (state !== 'absent') return state
    const builtin = yield* builtinPluginState({ id, settings: builtinSettings(id, layers) })
    if (builtin !== 'absent') return builtin
    // A plugin this build declares off while no distribution entry here carries it (`codemode`, the same table the
    // refusals place its operations from): nothing recorded means off, not a word nobody knows.
    return Object.hasOwn(dormantOperations, id) ? 'builtin-off' : 'absent'
  }).pipe(Effect.orElseSucceed(() => 'absent' as const))

/**
 * Built-in entries whose operations sit under a group another plugin also serves, so the operation id alone names the
 * wrong plugin: `code.run` is codemode's, while `code.*` is code-intel's group. The entry declares no
 * `capabilities.operations` prefix for them (its manifest only requires `models`), so the placement is declared here,
 * beside the refusal that reads it. Every id below is an entry this build ships off (`enabledByDefault: false`), which is
 * why a config that names none still means off; enabling one makes the exposure table answer and nothing here proves.
 */
const dormantOperations = { codemode: ['code.run', 'code.api'] } satisfies Record<string, ReadonlyArray<string>>

/** One built-in's command placement, as data a refusal reads: the plugin, the command words it would serve, and whether silence means off. */
interface Placement {
  readonly plugin: string
  /** The command words: a typed line that spells these, or starts with them, is this placement's (`traces`, `code run`). */
  readonly words: ReadonlyArray<string>
  /** Nothing recorded means off: a built-in this build does not load until a config turns it on, and that declares no entry. */
  readonly offWhenUnrecorded: boolean
}

/**
 * The command words of a declared operation prefix: a group prefix (`traces.*`) names the group (`traces`), and a single
 * operation names its own command (`code.run` → `code run`).
 */
const wordsOfPrefix = (prefix: string) => (prefix.endsWith('.*') ? [kebab(prefix.slice(0, -2))] : prefix.split('.').map(kebab))

/**
 * Whether a typed command line belongs to a placement: the line starts with the placement's own words, so `mao traces`
 * and `mao traces list` are the tracing plugin's group and `mao code run` is codemode's command. The reverse (`mao code`
 * for a placement spelled `code run`) is no evidence: that word belongs to the plugin whose group it is.
 */
const spells = (placement: ReadonlyArray<string>, words: ReadonlyArray<string>): boolean =>
  placement.length > 0 && placement.length <= words.length && placement.every((word, index) => words[index] === word)

/**
 * Every command placement this build declares, read as data: the runtime's own built-in entries (`traces.*` is the tracing
 * plugin's, `hooks.*` the external-hooks one), the operations a default installation exposes (`accounts.list` is
 * `ai-accounts`'s), and the dormants above. Nothing here is a list of words: a group word is a plugin's because that
 * plugin's manifest or exposure spells it.
 */
const placements = Effect.gen(function* () {
  const runtime = yield* Effect.promise(() => import('@maocode/runtime'))
  const exposed = yield* Effect.promise(() => import('./builtin-operations.gen.ts')).pipe(Effect.orElseSucceed(() => ({ builtinOperations: [] })))
  const declared = runtime.builtinPlugins.flatMap(entry =>
    (entry.manifest?.capabilities?.operations ?? []).map(prefix => ({ plugin: entry.id, words: wordsOfPrefix(prefix), offWhenUnrecorded: false })),
  ) satisfies ReadonlyArray<Placement>
  // One placement per group an exposed operation names (`accounts.list` → the `accounts` group of `ai-accounts`): the word a
  // person types when the plugin is off is the group, and the operation ids of a default installation are the declaration
  // that says whose group it is.
  const exposedBy = exposed.builtinOperations.flatMap(operation =>
    operation.origin?.kind === 'builtin'
      ? [{ plugin: operation.origin.plugin, words: operation.operation.split('.').slice(0, 1).map(kebab), offWhenUnrecorded: false }]
      : [],
  )
  const dormant = Object.entries(dormantOperations).flatMap(([plugin, operations]) =>
    operations.map(operation => ({ plugin, words: operation.split('.').map(kebab), offWhenUnrecorded: true })),
  )
  return [...declared, ...exposedBy, ...dormant] satisfies ReadonlyArray<Placement>
})

/**
 * The plugin this installation has off that would answer this command line, or `undefined` when that cannot be proven:
 * no placement spells the words, the plugins it spells are on, or more than one of them is off. A refusal that cannot name
 * one plugin leaves the existing answer alone rather than guessing.
 */
const offOwnerOf = (
  words: ReadonlyArray<string>,
): Effect.Effect<{ readonly plugin: string; readonly state: 'disabled' | 'builtin-off' } | undefined, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const matched = (yield* placements).filter(placement => spells(placement.words, words))
    const states = yield* Effect.forEach(
      [...new Set(matched.map(placement => placement.plugin))],
      plugin => Effect.map(pluginState(plugin), state => ({ plugin, state })),
      { concurrency: 4 },
    )
    const off: ReadonlyArray<{ readonly plugin: string; readonly state: 'disabled' | 'builtin-off' }> = states.flatMap(owner => {
      if (owner.state === 'disabled' || owner.state === 'builtin-off') return [{ plugin: owner.plugin, state: owner.state }]
      // Nothing recorded, and the declaration says silence means off (`codemode`): it is off, as a built-in this build
      // does not load until a config turns it on.
      const dormant = matched.some(placement => placement.plugin === owner.plugin && placement.offWhenUnrecorded)
      return owner.state === 'absent' && dormant ? [{ plugin: owner.plugin, state: 'builtin-off' as const }] : []
    })
    // No placement, every plugin it names is on, or more than one is off: nothing proves who owns the word, so the caller
    // keeps the answer it already had rather than guessing one.
    if (off.length !== 1) return undefined
    return off[0]
  }).pipe(Effect.orElseSucceed(() => undefined))

/**
 * Whether this installation's config names a plugin of its own: any `plugins.builtin.<id>` or `plugins.installed.<id>`
 * entry, or a `plugins.lock.json` that holds one. A default installation's config names none, which is what makes the
 * built-in snapshot a default installation's command list and no one else's. Read, never booted.
 */
const configNamesPlugins = Effect.gen(function* () {
  const where = yield* locate
  const path = yield* Path.Path
  const layers = yield* installedConfigs(where)
  const named = layers.some(layer =>
    Option.match(layer, {
      onNone: () => false,
      onSome: config => Object.keys(config.plugins?.builtin ?? {}).length > 0 || Object.keys(config.plugins?.installed ?? {}).length > 0,
    }),
  )
  if (named) return true
  const lockText = yield* readJson(path.join(where.home, 'plugins.lock.json'))
  return (
    Option.isSome(lockText) &&
    Option.match(Schema.decodeUnknownOption(Schema.fromJsonString(PluginLock))(lockText.value), {
      onNone: () => false,
      onSome: lock => Object.keys(lock.plugins ?? {}).length > 0,
    })
  )
}).pipe(Effect.orElseSucceed(() => false))

const pluginOf = (contribution: string) => contribution.slice(0, contribution.lastIndexOf('/'))

/**
 * Operation id → the plugin it belongs to, for the clash policy. An operation any built-in plugin implements is built
 * in, even while a plugin file replaces its implementation (a hot `threads.list` override keeps `mao threads list`);
 * otherwise it belongs to the plugin whose implementation wins. Without the plugin manager (`plugins.list`), or for an
 * operation `explain` cannot plan without an input, nothing is recorded and it counts as built in.
 */
const originsOf = (options: {
  readonly kernel: KernelShape
  readonly operations: ReadonlyArray<string>
  readonly explained: ReadonlyMap<string, PlanExplanation>
}) =>
  Effect.gen(function* () {
    const kinds = new Map(
      (yield* options.kernel.invokeEncoded('plugins.list', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PluginKinds)))).map(
        plugin => [plugin.id, plugin.kind] as const,
      ),
    )
    const origins = new Map<string, Origin>()
    for (const id of options.operations) {
      const plan = options.explained.get(id)
      if (plan === undefined) continue
      const plugins = [plan.impl.winner, ...plan.impl.shadowed.map(each => each.contribution)].map(pluginOf)
      const builtIn = plugins.find(plugin => kinds.get(plugin) === 'builtin')
      const winner = plugins[0] ?? ''
      origins.set(id, { plugin: builtIn ?? winner, kind: builtIn === undefined ? (kinds.get(winner) ?? 'builtin') : 'builtin' })
    }
    return origins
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
const bootPlansOf = (explained: ReadonlyMap<string, PlanExplanation>, unplanned: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const { PluginControl } = yield* Effect.promise(() => import('@maocode/runtime'))
    const control = yield* Effect.serviceOption(PluginControl)
    if (Option.isNone(control)) return undefined
    const active = yield* control.value.active
    const entryOf = new Map(Object.entries(active.members).flatMap(([entry, plugins]) => plugins.map(plugin => [plugin, entry] as const)))
    const plans = new Map<string, Set<string>>()
    for (const [id, plan] of explained) {
      const contributions = [
        plan.impl.winner,
        ...plan.impl.shadowed.map(shadowed => shadowed.contribution),
        ...plan.steps.map(step => step.contribution),
        ...plan.skipped.map(skipped => skipped.contribution),
      ]
      plans.set(id, new Set(contributions.flatMap(contribution => entryOf.get(pluginOf(contribution)) ?? [])))
    }
    const open = new Set(
      Object.entries(active.definitions())
        .filter(([, operations]) => operations.some(id => unplanned.has(id)))
        .map(([id]) => id),
    )
    return {
      bootOf: (operation: string, formatter: string | undefined) => {
        const own = [operation, ...(formatter === undefined ? [] : [formatter])].map(id => plans.get(id))
        const entries = new Set(own.flatMap(each => [...(each ?? [])]))
        if (own.includes(undefined) || entries.size === 0) return undefined
        if ([...entries].some(entry => open.has(entry) || describesRuntime.includes(entry))) return undefined
        return [...new Set([...entries, ...alwaysBooted])].sort()
      },
    }
  })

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
    const explained = new Map<string, PlanExplanation>()
    const unplanned = new Set<string>()
    yield* Effect.forEach(
      yield* kernel.operations,
      operation =>
        Effect.map(Effect.option(kernel.explain(operation)), plan => {
          if (Option.isSome(plan)) explained.set(operation.id, plan.value)
          if (Option.isNone(plan)) unplanned.add(operation.id)
        }),
      { discard: true },
    )
    const origins = yield* originsOf({ kernel, operations: catalog.tools.map(tool => tool.operation), explained })
    const plans = yield* bootPlansOf(explained, unplanned)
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

/**
 * What a project with no manifest of its own lists: the operations a default installation exposes, from the generated
 * snapshot (`builtin-operations.gen.ts`). Read on demand, so an invocation that never needs the generated table never
 * loads it, and `--help` lists the generated commands without booting a runtime to discover them.
 */
const builtinSnapshot: Effect.Effect<ReadonlyArray<ExposedOperation>> = Effect.promise(() => import('./builtin-operations.gen.ts')).pipe(
  Effect.map(module => module.builtinOperations),
  Effect.orElseSucceed((): ReadonlyArray<ExposedOperation> => []),
)

/** The cached manifest's operations, or the built-in snapshot when this project has none yet. */
const cachedOperations = (cached: Option.Option<Manifest>): Effect.Effect<ReadonlyArray<ExposedOperation>> =>
  Option.match(cached, { onNone: () => builtinSnapshot, onSome: manifest => Effect.succeed(manifest.operations) })

/** The manifest as it is on disk, and whether it is current: `mao ops exposed` and the pre-parse typo check. */
const inspect = Effect.gen(function* () {
  const where = yield* locate
  const cached = yield* read(where.file)
  const key = yield* signature(where)
  return {
    file: where.file,
    fresh: Option.isSome(cached) && cached.value.key === key,
    fromSnapshot: Option.isNone(cached),
    operations: yield* cachedOperations(cached),
  }
})

export interface ManifestInspection {
  readonly fresh: boolean
  /**
   * The list came from the built-in snapshot, not from this project's own manifest: it says what a default installation
   * exposes, so it may name a command this project lacks and lack one this project's config enables. Readers that list
   * commands use it; a reader that decides whether a typed word is a command must not (`./load.ts`, `cli.ts`).
   */
  readonly fromSnapshot: boolean
  readonly operations: ReadonlyArray<ExposedOperation>
}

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
  readonly inspected?: ManifestInspection | undefined
}) =>
  Effect.gen(function* () {
    if (options.mode === 'cached') {
      if (options.inspected !== undefined) return unnarrowed(options.inspected.operations)
      const where = yield* locate
      return unnarrowed(yield* cachedOperations(yield* read(where.file)))
    }
    const manifest = options.inspected ?? (yield* inspect)
    if (manifest.fresh) return manifest.operations
    return yield* options.boot(write).pipe(Effect.orElseSucceed(() => unnarrowed(manifest.operations)))
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<ExposedOperation> => []))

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

export const exposedManifest = { load, write, refresh, follow, inspect, offOwnerOf, pluginState, configNamesPlugins }
