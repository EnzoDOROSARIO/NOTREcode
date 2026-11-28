import { Effect, Schema } from 'effect'
import { Command } from 'effect/cli'
import { contributedRoots } from './contributed-index.ts'
import { contributedIndex } from './contributed.gen.ts'
import type { parserFor } from './contributed-parser.ts'
import { commandGroupAlias, describeCommand } from './command-table.ts'
import { cliErrors, type CliFailure } from './errors.ts'
import { type Generated, generatedCommands } from './exposed/commands.ts'
import { type RemoteTarget, remoteFlags, targetOf } from './remote-flags.ts'
import type { CliRequirements } from './runtime.ts'

type Declaration = (typeof contributedIndex)[number]
type Parser = ReturnType<typeof parserFor>
type CliCommand = Command.Command<string, never, unknown, CliFailure, CliRequirements>

/** What effect/cli parsed for one command: the module decodes its own Schema from these, so the CLI carries no unknown. */
export interface ContributedValues {
  readonly args: Readonly<Record<string, Schema.Json | undefined>>
  readonly flags: Readonly<Record<string, Schema.Json | undefined>>
}

const invoke = (options: {
  readonly entry: Declaration
  readonly parser: Parser
  readonly values: Parameters<Parser['input']>[0]
  readonly target: RemoteTarget
}) =>
  Effect.gen(function* () {
    const route = options.entry.path.join(' ')
    const usage = `mao ${route}`
    const input = yield* options.parser.input(options.values, usage)
    const loaders = yield* Effect.promise(() => import('./contributed-loaders.gen.ts'))
    const load = loaders.contributedLoaders.get(route)
    if (load === undefined) return yield* cliErrors.failure(`no plugin module for ${usage}`, 'Rebuild the CLI with `node --run regen`.', 'not_found')
    const command = yield* Effect.tryPromise({
      try: load,
      catch: error =>
        cliErrors.failure(
          `could not load the ${options.entry.plugin} command ${usage}: ${error instanceof Error ? error.message : String(error)}`,
          'Reinstall this build of `mao`, then try again.',
        ),
    })
    const { runContribution } = yield* Effect.promise(() => import('./contributed-runtime.ts'))
    return yield* runContribution({ command, input: { ...input, usage }, target: options.target, entry: options.entry })
  })

const describe = (entry: Declaration) => `${entry.summary}\n\n--json: ${entry.json}`

/**
 * A group a plugin contributes keeps the summary the command table already gives it (`commandGroups`), so `mao --help`
 * reads the same after the hand-written group moved into its plugin; a third-party root falls back to naming the plugin.
 */
const describeGroup = (route: string, plugin: string | undefined) => describeCommand(route) || `Commands contributed by ${plugin ?? 'plugins'}.`

/** One command: a group, a generated leaf, or a contributed leaf (which declares whether it can reach a server). */
const commandAt = (options: { readonly name: string; readonly exact: Declaration | undefined; readonly parser: Parser | undefined }): CliCommand => {
  const { name, exact, parser } = options
  if (exact === undefined || parser === undefined) return Command.make(name)
  const input = { entry: exact, parser }
  /** A command that declared itself local keeps its recorded help: no `--remote`, `--remote-url` or `--server`. */
  if (exact.remote !== undefined)
    return Command.make(name, { args: parser.args, flags: parser.flags }, values => invoke({ ...input, values, target: { _tag: 'Local' } }))
  return Command.make(name, { args: parser.args, flags: parser.flags, ...remoteFlags }, values => invoke({ ...input, values, target: targetOf(values) }))
}

const buildAt = (options: {
  readonly entries: ReadonlyArray<Declaration>
  readonly prefix: ReadonlyArray<string>
  readonly generated: Generated
  readonly parsers: ReadonlyMap<string, Parser>
}): ReadonlyArray<CliCommand> => {
  const children = new Map<string, Array<Declaration>>()
  for (const entry of options.entries) {
    const child = entry.path[options.prefix.length]
    if (child === undefined) continue
    const group = children.get(child) ?? []
    group.push(entry)
    children.set(child, group)
  }
  return [...children].map(([name, entries]): CliCommand => {
    const prefix = [...options.prefix, name]
    const route = prefix.join(' ')
    const exact = entries.find(entry => entry.path.length === prefix.length)
    const built = commandAt({ name, exact, parser: options.parsers.get(route) })
    // The letter this word answers to: the plugin declared it on the row, or the group declared it in the command table.
    const alias = exact?.alias ?? commandGroupAlias(route)
    const command = alias === undefined ? built : Command.withAlias(built, alias)
    const subcommands = buildAt({ ...options, entries, prefix })
    return command.pipe(
      Command.withDescription(exact === undefined ? describeGroup(route, entries[0]?.plugin) : describe(exact)),
      Command.withShortDescription(exact === undefined ? describeGroup(route, entries[0]?.plugin) : exact.summary),
      generatedCommands.withGenerated(options.generated, route, subcommands),
    )
  })
}

/** Skeletons drive root help and name completion. Only the selected group needs its static argument/flag syntax. */
export const contributedTree = {
  build: (generated: Generated, root?: string, parsers: ReadonlyMap<string, Parser> = new Map()) =>
    buildAt({ entries: root === undefined ? contributedIndex : contributedIndex.filter(entry => entry.path[0] === root), prefix: [], generated, parsers }),
  parsers: (word: string | undefined) => {
    if (word === undefined || !contributedRoots.includes(word)) return Effect.succeed(new Map<string, Parser>())
    return Effect.gen(function* () {
      const { contributedSyntax } = yield* Effect.promise(() => import('./contributed-syntax.gen.ts'))
      const { parserFor } = yield* Effect.promise(() => import('./contributed-parser.ts'))
      return new Map(
        [...contributedSyntax].filter(([route]) => route === word || route.startsWith(`${word} `)).map(([route, syntax]) => [route, parserFor(syntax)]),
      )
    })
  },
}
