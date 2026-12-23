import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { answers, answersFolder, type AnswerName } from './answers.ts'

/**
 * The registry as `notre` itself publishes it. Every reference page is generated from these outputs of the real CLI
 * (the same JSON an agent, a script or CI reads), never from a hand-kept list.
 */
export const Operation = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['query', 'mutation', 'stream', 'subscription']),
  description: Schema.optionalKey(Schema.String),
})
export type Operation = typeof Operation.Type

/** `operations.contracts`: every operation in a booted generation, streams and subscriptions of loaded plugins included. */
const ContractManifest = Schema.Struct({ operations: Schema.Array(Operation) })

export const Tool = Schema.Struct({
  operation: Schema.String,
  kind: Schema.Literals(['query', 'mutation']),
  title: Schema.optionalKey(Schema.String),
  description: Schema.String,
  readOnly: Schema.Boolean,
  destructive: Schema.Boolean,
  inputSchema: Schema.Json,
  outputSchema: Schema.Json,
  render: Schema.optionalKey(Schema.Json),
  cli: Schema.optionalKey(Schema.Json),
  complete: Schema.optionalKey(Schema.Json),
})
export type Tool = typeof Tool.Type

const Resource = Schema.Struct({
  uri: Schema.String,
  name: Schema.String,
  description: Schema.String,
  read: Schema.String,
  watch: Schema.NullOr(Schema.String),
})
const ToolsList = Schema.Struct({ tools: Schema.Array(Tool), resources: Schema.Array(Resource) })
type ToolsList = typeof ToolsList.Type

export const Command = Schema.Struct({
  path: Schema.String,
  summary: Schema.String,
  target: Schema.Struct({ kind: Schema.String, operations: Schema.optionalKey(Schema.Array(Schema.String)), action: Schema.optionalKey(Schema.String) }),
  json: Schema.String,
  generated: Schema.optionalKey(Schema.Boolean),
  /** The one-letter words that spell this command (`t l`), when every word of its path declares one. */
  shorthand: Schema.optionalKey(Schema.String),
})
export type Command = typeof Command.Type

export const Setting = Schema.Struct({
  key: Schema.String,
  /** Where the value lives in a config file (`plugins.builtin.goals.config.defaultMaxRounds`): the profile builder writes it there. */
  path: Schema.Array(Schema.String),
  description: Schema.String,
  scopes: Schema.Array(Schema.String),
  apply: Schema.String,
  secret: Schema.Boolean,
  hasDefault: Schema.Boolean,
  default: Schema.optionalKey(Schema.Json),
  env: Schema.NullOr(Schema.String),
  jsonSchema: Schema.Json,
})
export type Setting = typeof Setting.Type
const ConfigRegistry = Schema.Struct({
  plugins: Schema.Array(Schema.Struct({ id: Schema.String, description: Schema.String, settings: Schema.Array(Setting) })),
})
type ConfigRegistry = typeof ConfigRegistry.Type

/** A classification entry (`tools.exposed`): a tool, a resource, a page-only view, or an operation kept internal with the reason. */
const ExposureEntry = Schema.Struct({
  _tag: Schema.Literals(['Tool', 'Resource', 'Internal', 'View']),
  operation: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  read: Schema.optionalKey(Schema.String),
  watch: Schema.optionalKey(Schema.String),
})
type ExposureEntry = typeof ExposureEntry.Type

export interface Registry {
  /** Every classification mark: plugins' `exposeTools` plus the harness catalog (`tools.exposed`). */
  readonly exposures: ReadonlyArray<ExposureEntry>
  /** Every contract (`notre ops --json`), streams included. */
  readonly operations: ReadonlyArray<Operation>
  /** Every unary operation with its schemas, render spec and CLI naming (`tools.list { scope: 'all' }`). */
  readonly all: ToolsList
  /** What is exposed on every channel (`tools.list`). */
  readonly exposed: ToolsList
  /** The command table with the generated commands (`notre guide commands --json`). */
  readonly commands: ReadonlyArray<Command>
  /** The settings registry (`notre config schema --json`). */
  readonly config: ConfigRegistry
}

class CollectFailed extends Schema.TaggedError<CollectFailed>()('CollectFailed', { command: Schema.String, message: Schema.String, hint: Schema.String }) {}

/** Machine-specific paths a value may mention (the scratch home): replaced, so the pages are the same on every machine. */
const scrub = (text: string, home: string) => text.split(home).join('<home>')

/** A built-in as `notre plugins list --json` shows it: its switch state and the operations it registers. */
export const ListedPlugin = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  kind: Schema.String,
  status: Schema.String,
  /** `null` for a built-in that is off: it was never loaded. */
  version: Schema.NullOr(Schema.String),
  exposes: Schema.Array(Schema.String),
  permissions: Schema.Array(Schema.String),
})
export type ListedPlugin = typeof ListedPlugin.Type

/** A built-in user profile (`profiles.list`): the profile builder offers it as a starting point. */
const BuiltinProfile = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  source: Schema.String,
  enables: Schema.Array(Schema.String),
  disables: Schema.Array(Schema.String),
})
type BuiltinProfile = typeof BuiltinProfile.Type

/**
 * Every answer of one fresh, empty installation (no project, no account, empty environment), so the output depends on the
 * checkout only: one process boots once and writes them (`installation.ts`). The node binary is absolute: a PATH lookup
 * can stall under Nix shims.
 */
const readInstallation = (repo: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-docs-' }))
    const handle = yield* spawner.spawn(
      ChildProcess.make(host.execPath, [path.join(repo, 'docs/src/installation.ts')], {
        cwd: home,
        stdin: 'ignore',
        stdout: 'ignore',
        env: { NOTRECODE_HOME: home, HOME: home, NO_COLOR: '1' },
        extendEnv: false,
      }),
    )
    const stderr = yield* Stream.mkString(Stream.decodeText(handle.stderr))
    const code = yield* handle.exitCode
    if (code !== 0)
      return yield* new CollectFailed({
        command: 'docs/src/installation.ts',
        message: `exited ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`,
        hint: 'Run the command it names (or `node apps/cli/src/main.ts plugins list`) in the checkout, fix what it reports, then rebuild the docs.',
      })
    const read = <S extends Schema.Top>(name: AnswerName | 'defaults', schema: S) =>
      Effect.flatMap(fs.readFileString(path.join(home, answersFolder, `${name}.json`)), text =>
        Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(scrub(text, home)).pipe(
          Effect.mapError(error => {
            const command = name === 'defaults' ? 'node docs/src/installation.ts' : `notre ${answers[name].join(' ')}`
            return new CollectFailed({ command, message: error.message.slice(0, 400), hint: `Make \`${command}\` answer what docs/src/collect.ts reads.` })
          }),
        ),
      )

    return yield* Effect.all({
      defaults: read('defaults', Schema.Array(Schema.String)),
      operations: read('operations', Schema.Array(Operation)),
      contracts: read('contracts', ContractManifest),
      exposures: read('exposures', Schema.Array(ExposureEntry)),
      all: read('all', ToolsList),
      commands: read('commands', Schema.Array(Command)),
      config: read('config', ConfigRegistry),
      plugins: read('plugins', Schema.Array(ListedPlugin)),
      profiles: read('profiles', Schema.Struct({ profiles: Schema.Array(BuiltinProfile) })),
    })
  }).pipe(
    Effect.scoped,
    // The boot takes seconds; one that is still silent after two minutes is stuck, not slow.
    Effect.timeoutOrElse({
      duration: '120 seconds',
      orElse: () =>
        Effect.fail(
          new CollectFailed({
            command: 'docs/src/installation.ts',
            message: 'did not finish within 120 s',
            hint: 'Run `node <checkout>/docs/src/installation.ts` from an empty directory, with HOME and NOTRECODE_HOME set to it, to see where it stops.',
          }),
        ),
    }),
    Effect.withSpan('docs collect'),
  )

export interface CatalogRegistry {
  /** The ids of the built-ins a fresh installation loads. */
  readonly defaults: ReadonlyArray<string>
  /** The built-ins with every switch on, so an off-by-default plugin still lists its operations. */
  readonly enabled: ReadonlyArray<ListedPlugin>
  /** `notre ops --json` merged with `operations.contracts` and `tools.list { scope: 'all' }` on a boot with every built-in on: the kind of each operation, streams and subscriptions included. */
  readonly operations: ReadonlyArray<Operation>
  /** `tools.list { scope: 'all' }` with every built-in on: descriptions and flags of their operations. */
  readonly tools: ToolsList
  /** `notre guide commands --json` with every built-in on: the command that runs each operation. */
  readonly commands: ReadonlyArray<Command>
  /** The built-in user profiles (`minimal`, `full`) on a default installation. */
  readonly profiles: ReadonlyArray<BuiltinProfile>
}

/**
 * Every operation the CLI publishes: the static contract registry (`notre ops --json`, which lists no contract of a
 * plugin that was not loaded) plus every contract a boot with every built-in on registers (`operations.contracts`,
 * streams and subscriptions of lazily loaded plugins included) plus `tools.list { scope: 'all' }` (the unary
 * operations with their schemas), so an off-by-default plugin's operations are documented too.
 */
const publishedOperations = (sources: {
  readonly staticOperations: ReadonlyArray<Operation>
  readonly contracts: ReadonlyArray<Operation>
  readonly all: ToolsList
}): ReadonlyArray<Operation> => {
  const operations = new Map(sources.staticOperations.map(operation => [operation.id, operation] as const))
  for (const operation of sources.contracts) if (!operations.has(operation.id)) operations.set(operation.id, operation)
  for (const tool of sources.all.tools)
    if (!operations.has(tool.operation)) operations.set(tool.operation, { id: tool.operation, kind: tool.kind, description: tool.description })
  return [...operations.values()]
}

/**
 * What `tools.list` answers without a scope: the full list with only the operations marked as tools, read from the two
 * answers a collection already holds instead of one more boot.
 */
export const exposedOf = (sources: { readonly exposures: ReadonlyArray<ExposureEntry>; readonly all: ToolsList }): ToolsList => {
  const marked = new Set(sources.exposures.flatMap(entry => (entry._tag === 'Tool' && entry.operation !== undefined ? [entry.operation] : [])))
  return { tools: sources.all.tools.filter(tool => marked.has(tool.operation)), resources: sources.all.resources }
}

interface Installation {
  /** The reference: every contract, classification, command and setting, as the real `notre` serves them. */
  readonly registry: Registry
  /** The catalog: the built-ins a default installation runs, and the same registry with every built-in on. */
  readonly catalog: CatalogRegistry
}

/**
 * One installation read through the real CLI's commands with every built-in switched on, so the reference documents what
 * the software can do and not only what a fresh install loads (`checks.run`, `questions.ask`, `runs.storage`, the layout
 * presets, … are off by default).
 */
export const collectInstallation = (repo: string) =>
  Effect.map(readInstallation(repo), (on): Installation => {
    const registry: Registry = {
      operations: publishedOperations({ staticOperations: on.operations, contracts: on.contracts.operations, all: on.all }),
      exposures: on.exposures,
      all: on.all,
      exposed: exposedOf(on),
      commands: on.commands,
      config: on.config,
    }
    const enabled = on.plugins.filter(plugin => plugin.kind === 'builtin')
    // Switched on is not loaded: an entry this build only lists (`web` in the CLI) loads on no installation of it.
    const loads = new Set(enabled.flatMap(plugin => (plugin.status === 'enabled' ? [plugin.id] : [])))

    return {
      registry,
      catalog: {
        defaults: on.defaults.filter(id => loads.has(id)),
        enabled,
        operations: registry.operations,
        tools: on.all,
        commands: on.commands,
        profiles: on.profiles.profiles.filter(profile => profile.source === 'builtin'),
      },
    }
  })
