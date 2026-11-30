import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { PluginImports, type SourceFile } from './imports.ts'

/**
 * A CLI command module that imports one plugin's operations and nothing of the CLI's own: the command belongs in that
 * plugin (golden rule 1, "everything is a plugin"; A1, "a capability the user has, the agent gets").
 */
export interface OffendingCommand {
  /** The module, relative to `apps/cli/src`: `commands/runs.ts`. */
  readonly command: string
  /** The one plugin whose `contracts` it imports: `@maocode/runs`. */
  readonly plugin: string
}

/** A module of the CLI that is its own wiring, and why a command module may import it without being a plugin's. */
interface CoreModule {
  /** The module, relative to `apps/cli/src`: `runtime.ts`, `commands/lkg.ts`. */
  readonly module: string
  readonly reason: string
}

/**
 * The CLI-core modules: what a command imports when it runs the installation rather than one plugin's operations. This is
 * the whole allowlist, each entry argued. A command that boots the kernel, supervises the served server, provisions the
 * home directory, moves the installation between builds or upgrades it is the CLI's business; a command that only calls
 * one plugin's operations is that plugin's.
 */
const coreModules: ReadonlyArray<CoreModule> = [
  {
    module: 'runtime.ts',
    reason: "the CLI's requirement and layer wiring: a command that boots a plugin's runtime builds the CLI's own context",
  },
  {
    module: 'served.ts',
    reason: 'attaches to the shared served server: the process and its protocol belong to the CLI, not to the plugin it serves',
  },
  { module: 'commands/serve.ts', reason: 'runs the served server for this installation, which is the CLI starting itself' },
  { module: 'commands/serve-install.ts', reason: 'installs the served server as a user service: installation lifecycle, not a plugin capability' },
  { module: 'commands/serve-restart.ts', reason: 'restarts the served server: installation lifecycle, not a plugin capability' },
  { module: 'commands/setup.ts', reason: 'provisions the home directory and the account the whole installation reads' },
  { module: 'commands/setup-web.ts', reason: 'provisions the web app assets of this installation' },
  { module: 'commands/setup-bridge.ts', reason: 'provisions the bridge profile the installation hands to its provider CLIs' },
  { module: 'commands/setup-bridge-assets.ts', reason: 'writes the bridge assets setup installed, so setup owns both halves' },
  { module: 'commands/lkg.ts', reason: 'moves the installation between build generations, which no single plugin owns' },
  { module: 'commands/upgrade.ts', reason: 'upgrades the installation itself, which no single plugin owns' },
]

/**
 * The plugin a specifier names operations of, `@maocode/runs` for `@maocode/runs/contracts`, or `undefined` for anything
 * else: a package library's contract (`@maocode/runtime-contracts`) is not a plugin's, and an implementation subpath is
 * the other check's business (`imports.ts`), not this one's.
 */
const contractsPattern = /^@maocode\/([a-z0-9-]+)\/contracts(?:\/|$)/

const pluginOf = (specifier: string): string | undefined => contractsPattern.exec(specifier)?.[1]

/** The plugins one file imports operations of, in first-import order, once each. */
const pluginsOf = (file: SourceFile): ReadonlyArray<string> => {
  const names: Array<string> = []
  for (const { specifier } of PluginImports.of(file)) {
    const plugin = pluginOf(specifier)
    if (plugin !== undefined && !names.includes(plugin)) names.push(plugin)
  }
  return names
}

/** A relative specifier resolved against the importing module's directory, with no `.` or `..` left. */
const resolveRelative = (from: string, specifier: string): string => {
  const base = from.split('/').slice(0, -1)
  for (const segment of specifier.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') base.pop()
    else base.push(segment)
  }
  return base.join('/')
}

/** Whether one file imports a CLI-core module: the resolved target of one of its relative imports is on the allowlist. */
const importsCore = (file: SourceFile): boolean =>
  PluginImports.of(file).some(({ specifier }) => specifier.startsWith('.') && coreModules.some(core => core.module === resolveRelative(file.path, specifier)))

const offendersIn = (options: { readonly files: ReadonlyArray<SourceFile> }): ReadonlyArray<OffendingCommand> =>
  options.files.flatMap((file): ReadonlyArray<OffendingCommand> => {
    // A core command may import one plugin: moving it would move the installation's own wiring into a plugin.
    if (coreModules.some(core => core.module === file.path)) return []
    const [plugin, ...others] = pluginsOf(file)
    // Zero plugins imports nothing this check owns; two or more could not move wholesale into either.
    if (plugin === undefined || others.length > 0) return []
    if (importsCore(file)) return []
    return [{ command: file.path, plugin: `@maocode/${plugin}` }]
  })

const describe = (offender: OffendingCommand): string =>
  `${offender.command} imports only ${offender.plugin}/contracts: a command with no CLI-core wiring belongs in the plugin (A1)`

const same = (left: OffendingCommand, right: OffendingCommand): boolean => left.command === right.command && left.plugin === right.plugin

/** The offenders the ratchet file does not list: each one is a red until it moves into its plugin. */
const unlisted = (options: {
  readonly found: ReadonlyArray<OffendingCommand>
  readonly ratchet: ReadonlyArray<OffendingCommand>
}): ReadonlyArray<OffendingCommand> => options.found.filter(offender => !options.ratchet.some(row => same(row, offender)))

/** The rows that stopped offending: the file may only shrink, so a row is dropped once its command has moved. */
const stale = (options: {
  readonly found: ReadonlyArray<OffendingCommand>
  readonly ratchet: ReadonlyArray<OffendingCommand>
}): ReadonlyArray<OffendingCommand> => options.ratchet.filter(row => !options.found.some(offender => same(row, offender)))

/** The ratchet file: today's offenders, which may only shrink as A1 moves them into their plugins. */
const Ratchet = Schema.Struct({
  offenders: Schema.Array(
    Schema.Struct({
      command: Schema.String,
      plugin: Schema.String,
    }),
  ),
})

/** Every command module of the CLI, named relative to `apps/cli/src` (`commands/runs.ts`). */
const commandSources = (root: string): Effect.Effect<ReadonlyArray<SourceFile>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(root, 'apps/cli/src/commands')
    const names = (yield* fs.readDirectory(directory)).filter(name => name.endsWith('.ts')).toSorted()
    return yield* Effect.forEach(names, name => Effect.map(fs.readFileString(path.join(directory, name)), text => ({ path: `commands/${name}`, text })), {
      concurrency: 'inherit',
    })
  })

/**
 * The CLI's command modules and the one-plugin commands among them. Pure where it judges a set of sources the test hands
 * it; `sources` reads the workspace. `node tooling/plugin-boundaries/cli-commands.ts --write` rewrites the ratchet file.
 */
export class CliCommands {
  static readonly core = coreModules
  static readonly sources = commandSources
  static readonly offenders = offendersIn
  static readonly describe = describe
  static readonly unlisted = unlisted
  static readonly stale = stale
  static readonly ratchetFromJson = Schema.fromJsonString(Ratchet)
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const root = path.resolve(import.meta.dirname, '../..')
  const found = CliCommands.offenders({ files: yield* CliCommands.sources(root) })
  const ratchetPath = path.join(root, 'tooling/plugin-boundaries/cli-commands.json')
  const ratchet = yield* fs.readFileString(ratchetPath).pipe(Effect.flatMap(Schema.decodeUnknownEffect(CliCommands.ratchetFromJson)))
  if (!args.includes('--write')) {
    for (const offender of CliCommands.unlisted({ found, ratchet })) yield* Console.log(`not in the ratchet: ${CliCommands.describe(offender)}`)
    for (const offender of CliCommands.stale({ found, ratchet })) yield* Console.log(`fixed, drop the row: ${offender.command} (${offender.plugin})`)
    if (CliCommands.unlisted({ found, ratchet }).length === 0 && CliCommands.stale({ found, ratchet }).length === 0)
      return yield* Console.log(`cli commands: ${found.length} one-plugin command(s), all in the ratchet.`)
    return
  }
  const rows = [...found].sort((left, right) => left.command.localeCompare(right.command))
  yield* fs.writeFileString(ratchetPath, `${JSON.stringify({ offenders: rows }, null, 2)}\n`)
  yield* Console.log(`Wrote ${rows.length} row(s) to tooling/plugin-boundaries/cli-commands.json.`)
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
