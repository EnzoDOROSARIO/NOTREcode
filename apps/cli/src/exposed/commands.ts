import { Argument, Command, CommandSpec, Flag } from 'effect/cli'
import { Effect, Option } from 'effect'
import { commandGroups } from '../command-table.ts'
import { cliErrors, type CliFailure } from '../errors.ts'
import type { CliRequirements } from '../runtime.ts'
import { exposedPlan, type GeneratedCommand } from './plan.ts'
import type { FieldSpec } from '@maocode/mcp/schema-fields'

/** The generated commands one `mao` invocation parses with (empty: only the hand-written tree). */
export interface Generated {
  readonly commands: ReadonlyArray<GeneratedCommand>
}

const noGenerated: Generated = { commands: [] }

/** Help lists generated commands under their own heading, so a reader sees which commands came from exposure. */
const generatedHeading = 'GENERATED (exposed operations)'

const scalarFlag = (field: FieldSpec): Flag.Flag<unknown> => {
  switch (field.type) {
    case 'integer':
      return Flag.map(Flag.Int(field.flag), (value): unknown => value)
    case 'number':
      return Flag.map(Flag.Finite(field.flag), (value): unknown => value)
    case 'boolean':
      return Flag.map(Flag.Boolean(field.flag), (value): unknown => value)
    case 'choice': {
      const [first, ...rest] = field.choices
      return first === undefined ? Flag.String(field.flag) : Flag.map(Flag.Literals(field.flag, [first, ...rest]), (value): unknown => value)
    }
    case 'string':
    case 'json':
      return Flag.String(field.flag)
  }
}

/** Every flag is optional on the command line: `--input` may carry the value; the handler checks what is required. */
const flagOf = (field: FieldSpec): Flag.Flag<unknown> => {
  const described = (flag: Flag.Flag<unknown>) => Flag.withDescription(flag, `${field.required ? '(required) ' : ''}${field.description}`.trim())
  if (field.repeated) return described(Flag.map(Flag.atLeast(scalarFlag(field), 0), (values): unknown => (values.length === 0 ? undefined : values)))
  return described(Flag.map(Flag.optional(scalarFlag(field)), (value): unknown => Option.getOrUndefined(value)))
}

const fieldKey = (index: number) => `field${index}`

interface LeafValues {
  readonly fields: Readonly<Record<string, unknown>>
  readonly id: Option.Option<string>
  readonly input: Option.Option<string>
  readonly yes: boolean
}

/** The call itself loads on demand: building the command tree for `--help` never imports the runtime. */
const handle =
  (command: GeneratedCommand) =>
  (values: LeafValues): Effect.Effect<void, CliFailure, CliRequirements> =>
    Effect.flatMap(
      Effect.promise(() => import('./call.ts')),
      module =>
        module.callGenerated({
          command,
          values: command.fields.map((_, index) => values.fields[fieldKey(index)]),
          positional: Option.getOrUndefined(values.id),
          input: Option.getOrUndefined(values.input),
          yes: values.yes,
        }),
    ).pipe(Effect.mapError(cliErrors.renderError))

const leaf = (command: GeneratedCommand) => {
  const operationId = command.exposed.operation
  const name = command.path.at(-1) ?? operationId
  const common = {
    input: Flag.optional(Flag.String('input')).pipe(Flag.withDescription('The whole input as one JSON object, or - for stdin; flags set on top of it win.')),
    // Accepted everywhere so scripts can pass it uniformly; listed only where it confirms something.
    yes: command.destructive
      ? Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withDescription('Confirm without asking (required when nobody can be asked: a pipe, --json).'))
      : Flag.Boolean('yes').pipe(Flag.withDefault(false), Flag.withHidden),
    // A record, not an array: effect/cli collects flags from a config's object fields.
    fields: Object.fromEntries(command.fields.map((field, index) => [fieldKey(index), flagOf(field)])),
  }
  const kindLine = command.exposed.readOnly ? 'read-only' : command.destructive ? 'destructive: asks first, or pass --yes' : 'changes state'
  const description = `${command.exposed.description}\n\nCalls ${operationId} (${kindLine}).\n\n--json: ${exposedPlan.jsonShape(operationId)}`
  const made =
    command.positional === undefined
      ? Command.make(name, common, values => handle(command)({ ...values, id: Option.none() }))
      : Command.make(
          name,
          {
            ...common,
            id: Argument.optional(Argument.String(command.positional.flag)).pipe(
              Argument.withDescription(`${command.positional.description} Same as --${command.positional.flag}.`),
            ),
          },
          handle(command),
        )
  return made.pipe(Command.withDescription(description), Command.withShortDescription(exposedPlan.summaryOf(command)))
}

/** Any generated command: its own input is private to it, so the tree only needs its errors and requirements. */
type GeneratedCli = Command.Command<string, never, unknown, CliFailure, CliRequirements>

const startsWith = (path: ReadonlyArray<string>, prefix: ReadonlyArray<string>) => prefix.every((segment, index) => path[index] === segment)

/**
 * The generated commands directly under `path`, except names in `taken` (hand-written ones win). A name that is both
 * an operation and a prefix of longer ones (`mcp.servers` and `mcp.servers.list`) is one command with subcommands.
 */
const childrenAt = (generated: Generated, path: ReadonlyArray<string>, taken: ReadonlySet<string>): ReadonlyArray<GeneratedCli> => {
  const below = generated.commands.filter(command => command.path.length > path.length && startsWith(command.path, path))
  const names = [...new Set(below.map(command => command.path[path.length] ?? ''))].filter(name => !taken.has(name)).sort()
  return names.map((name): GeneratedCli => {
    const here = [...path, name]
    const exact = below.find(command => command.path.length === here.length && startsWith(command.path, here))
    const deeper = childrenAt(generated, here, new Set())
    if (exact !== undefined) return deeper.length === 0 ? leaf(exact) : Command.withSubcommands(leaf(exact), deeper)
    // A group with a `list` verb runs it when called bare: `mao backlog` is `mao backlog list` with no flags.
    const list = below.find(command => command.path.length === here.length + 1 && startsWith(command.path, [...here, 'list']))
    const group =
      list === undefined ? Command.make(name) : Command.make(name, {}, () => handle(list)({ fields: {}, id: Option.none(), input: Option.none(), yes: false }))
    return group.pipe(Command.withDescription(groupDescription(here)), Command.withSubcommands(deeper))
  })
}

const groupDescription = (path: ReadonlyArray<string>) =>
  commandGroups[path.join(' ')] ?? `Exposed operations under ${path.join('.')}.* (each one a command generated from its input schema).`

/**
 * `Command.withSubcommands` for a hand-written group: its own subcommands, then the generated ones under the same path
 * that no hand-written subcommand already names. effect/cli keeps only the last subcommand list, so this is the one call.
 */
const withGenerated =
  <const Subcommands extends ReadonlyArray<Command.Command.Any>>(generated: Generated, path: string, subcommands: Subcommands) =>
  <Name extends string, Input, ContextInput, E, R>(self: Command.Command<Name, Input, ContextInput, E, R>) => {
    const extra = childrenAt(generated, path.split(' '), new Set(subcommands.map(sub => sub.name)))
    return Command.withSubcommands(self, [...subcommands, ...(extra.length === 0 ? [] : [{ group: generatedHeading, commands: extra }])])
  }

/**
 * A hand-written leaf (`mao tools`) with generated commands under its name gets them as subcommands, unless it takes a
 * positional argument: `mao wake <thread> …` cannot also be `mao wake <verb>`, so those stay reachable as `mao tool <id>`.
 */
const attachGenerated = <Name extends string, Input, ContextInput, E, R>(generated: Generated, command: Command.Command<Name, Input, ContextInput, E, R>) => {
  const spec = Option.getOrUndefined(CommandSpec.resolve(command, [command.name]))
  const extra = spec === undefined || spec.arguments.length > 0 || spec.subcommands.length > 0 ? [] : childrenAt(generated, [command.name], new Set())
  // effect/cli keeps only the last subcommand list: a command that has one, or no generated verbs, stays as it is.
  if (extra.length === 0) return command
  return Command.withSubcommands(command, [{ group: generatedHeading, commands: extra }])
}

/** Top-level groups only generated commands live in (`mao agent delegate`, `mao events recent`). */
const topLevelGenerated = (generated: Generated, taken: ReadonlySet<string>) => childrenAt(generated, [], taken)

/** Builds the effect/cli commands for the generated table and merges them into the hand-written tree. */
export const generatedCommands = {
  none: noGenerated,
  heading: generatedHeading,
  withGenerated,
  attach: attachGenerated,
  topLevel: topLevelGenerated,
}
