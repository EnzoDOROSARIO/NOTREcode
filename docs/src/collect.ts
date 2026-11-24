import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The registry as `mao` itself publishes it. Every reference page is generated from these outputs of the real CLI
 * (the same JSON an agent, a script or CI reads), never from a hand-kept list.
 */
export const Operation = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['query', 'mutation', 'stream', 'subscription']),
  description: Schema.optionalKey(Schema.String),
})
export type Operation = typeof Operation.Type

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

export const Resource = Schema.Struct({
  uri: Schema.String,
  name: Schema.String,
  description: Schema.String,
  read: Schema.String,
  watch: Schema.NullOr(Schema.String),
})
export const ToolsList = Schema.Struct({ tools: Schema.Array(Tool), resources: Schema.Array(Resource) })
export type ToolsList = typeof ToolsList.Type

export const Command = Schema.Struct({
  path: Schema.String,
  summary: Schema.String,
  target: Schema.Struct({ kind: Schema.String, operations: Schema.optionalKey(Schema.Array(Schema.String)), action: Schema.optionalKey(Schema.String) }),
  json: Schema.String,
  generated: Schema.optionalKey(Schema.Boolean),
})
export type Command = typeof Command.Type

export const Setting = Schema.Struct({
  key: Schema.String,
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
export const ConfigRegistry = Schema.Struct({
  plugins: Schema.Array(Schema.Struct({ id: Schema.String, description: Schema.String, settings: Schema.Array(Setting) })),
})
export type ConfigRegistry = typeof ConfigRegistry.Type

/** A classification entry (`tools.exposed`): a tool, a resource, or an operation kept internal with the reason. */
export const ExposureEntry = Schema.Struct({
  _tag: Schema.Literals(['Tool', 'Resource', 'Internal']),
  operation: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  read: Schema.optionalKey(Schema.String),
  watch: Schema.optionalKey(Schema.String),
})
export type ExposureEntry = typeof ExposureEntry.Type

export interface Registry {
  /** Every classification mark: plugins' `exposeTools` plus the harness catalog (`tools.exposed`). */
  readonly exposures: ReadonlyArray<ExposureEntry>
  /** Every contract (`mao ops --json`), streams included. */
  readonly operations: ReadonlyArray<Operation>
  /** Every unary operation with its schemas, render spec and CLI naming (`tools.list { scope: 'all' }`). */
  readonly all: ToolsList
  /** What is exposed on every channel (`tools.list`). */
  readonly exposed: ToolsList
  /** The command table with the generated commands (`mao guide commands --json`). */
  readonly commands: ReadonlyArray<Command>
  /** The settings registry (`mao config schema --json`). */
  readonly config: ConfigRegistry
}

class CollectFailed extends Schema.TaggedError<CollectFailed>()('CollectFailed', { command: Schema.String, message: Schema.String, hint: Schema.String }) {}

/** Machine-specific paths a value may mention (the scratch home): replaced, so the pages are the same on every machine. */
const scrub = (text: string, home: string) => text.split(home).join('<home>')

/**
 * One `mao` invocation on a fresh, empty installation (no project, no account, empty environment), so the output
 * depends on the checkout only. The node binary is absolute: a PATH lookup can stall under Nix shims.
 */
const mao = <S extends Schema.Top>(options: { readonly repo: string; readonly args: ReadonlyArray<string>; readonly schema: S }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-docs-' }))
      const command = `mao ${options.args.join(' ')}`
      const handle = yield* spawner.spawn(
        ChildProcess.make(host.execPath, [path.join(options.repo, 'apps/cli/src/main.ts'), ...options.args], {
          cwd: home,
          stdin: 'ignore',
          env: { MAOCODE_HOME: home, HOME: home, NO_COLOR: '1' },
          extendEnv: false,
        }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      const code = yield* handle.exitCode
      const failed = (message: string) =>
        new CollectFailed({
          command,
          message,
          hint: `Run \`node apps/cli/src/main.ts ${options.args.join(' ')}\` in the checkout, fix what it reports, then rebuild the docs.`,
        })
      if (code !== 0) return yield* failed(`exited ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 400)}`)
      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(options.schema))(scrub(stdout, home)).pipe(
        Effect.mapError(error => failed(error.message.slice(0, 400))),
      )
    }),
  ).pipe(Effect.withSpan('docs collect', { attributes: { command: options.args.slice(0, 2).join(' ') } }))

export const collectRegistry = (repo: string) =>
  Effect.all(
    {
      operations: mao({ repo, args: ['ops', '--json'], schema: Schema.Array(Operation) }),
      exposures: mao({ repo, args: ['ops', 'run', 'tools.exposed', '{}', '--json'], schema: Schema.Array(ExposureEntry) }),
      all: mao({ repo, args: ['ops', 'run', 'tools.list', '{"scope":"all"}', '--json'], schema: ToolsList }),
      exposed: mao({ repo, args: ['ops', 'run', 'tools.list', '{}', '--json'], schema: ToolsList }),
      commands: mao({ repo, args: ['guide', 'commands', '--json'], schema: Schema.Array(Command) }),
      config: mao({ repo, args: ['config', 'schema', '--json'], schema: ConfigRegistry }),
    },
    // Each call has its own home, so they run side by side.
    { concurrency: 'unbounded' },
  ).pipe(Effect.map((registry): Registry => registry))
