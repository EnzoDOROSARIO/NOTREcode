import { type CommandEntry, commandTable } from '../command-table.ts'
import type { ExposedOperation } from './manifest.ts'
import { type FieldSpec, fieldsOf, kebab } from '@maocode/mcp/schema-fields'

/** One positional argument of a generated command. */
export interface PositionalSpec {
  readonly field: FieldSpec
  /** Read when the argument is omitted (`MAO_THREAD_ID`). */
  readonly env: string | undefined
  /** An array field: every remaining argument (`<file…>`). */
  readonly variadic: boolean
}

/** One `mao <group> <verb>` generated from an exposed operation. */
export interface GeneratedCommand {
  /** `reviews.requestChanges` → `['reviews', 'request-changes']`, or the exposure's `cli.path`. */
  readonly path: ReadonlyArray<string>
  /** Other paths that run the same command, unlisted in help and completion (`cli.aliases`). */
  readonly aliases: ReadonlyArray<ReadonlyArray<string>>
  readonly exposed: ExposedOperation
  /** Flags, in schema order; the confirm opt-in is not among them (`--yes` sets it). */
  readonly fields: ReadonlyArray<FieldSpec>
  /** Flag name → the other spellings it accepts (`cli.flags`). */
  readonly flagAliases: Readonly<Record<string, ReadonlyArray<string>>>
  /** The arguments, in order (`cli.positional`, else the id the command acts on: `mao reviews get <reviewId>`). */
  readonly positionals: ReadonlyArray<PositionalSpec>
  /** The first argument, which completion offers candidates for. */
  readonly positional: FieldSpec | undefined
  /** The input key `--yes` sets to `true`, when the operation has the destructive opt-in. */
  readonly confirmKey: string | undefined
  /** Destructive (marked so, or it takes the opt-in): a terminal asks first, anything else needs `--yes`. */
  readonly destructive: boolean
  /** Flag name → the exposed list operation whose results complete it (`review-id` → `reviews.list`). */
  readonly idLists: Readonly<Record<string, string>>
  /** Flag name → the dotted path to the rows in its list's output, when the exposure names one (`columns`). */
  readonly idRows: Readonly<Record<string, string>>
}

/** Global and generated flags a field must not shadow; a field that would is spelled `--<name>-value`. */
const reserved = new Set(['json', 'quiet', 'q', 'no-color', 'help', 'h', 'version', 'input', 'yes'])

const idField = /^(?:id|thread|[a-z][A-Za-z]*Id)$/u

/**
 * `id` in `<group>.<verb>` lists from `<group>.list`; `thread`/`threadId` from `threads.list`; `<x>Id` from `<x>s.list`.
 * Only exposed list operations count, so completing never calls something the channel does not offer.
 */
const listFor = (options: { readonly group: string; readonly field: string; readonly exposed: ReadonlySet<string> }) => {
  const candidate =
    options.field === 'id'
      ? `${options.group}.list`
      : options.field === 'thread' || options.field === 'threadId'
        ? 'threads.list'
        : `${options.field.slice(0, -2)}s.list`
  return options.exposed.has(candidate) ? candidate : undefined
}

const pathOf = (operationId: string) => operationId.split('.').map(kebab)

/** What the hand-written commands stand in for: their paths, and the operations they name in `replaces`. */
export interface HandWritten {
  readonly paths: ReadonlySet<string>
  readonly replaces: ReadonlySet<string>
}

const handWritten = (table: ReadonlyArray<CommandEntry> = commandTable): HandWritten => ({
  paths: new Set(table.map(entry => entry.path)),
  replaces: new Set(table.flatMap(entry => entry.replaces ?? [])),
})

/** `cli.flags` renames a field's flag (keyed by the dotted input field) and gives it aliases. */
const namedFields = (operation: ExposedOperation, fields: ReadonlyArray<FieldSpec>) => {
  const names = operation.cli?.flags ?? {}
  const renamed = fields.map(field => {
    const name = names[field.key.join('.')]
    if (name === undefined) return { field: reserved.has(field.flag) ? { ...field, flag: `${field.flag}-value` } : field, aliases: [] }
    return typeof name === 'string' ? { field: { ...field, flag: name }, aliases: [] } : { field: { ...field, flag: name.name }, aliases: name.aliases }
  })
  return {
    fields: renamed.map(each => each.field),
    flagAliases: Object.fromEntries(renamed.filter(each => each.aliases.length > 0).map(each => [each.field.flag, each.aliases] as const)),
  }
}

/** `cli.positional` in order; without it, the required id-like string the command acts on (`mao notes get <id>`). */
const positionalsOf = (operation: ExposedOperation, fields: ReadonlyArray<FieldSpec>): ReadonlyArray<PositionalSpec> => {
  const declared = operation.cli?.positional
  if (declared === undefined) {
    const id = fields.find(field => field.key.length === 1 && field.type === 'string' && !field.repeated && field.required && idField.test(field.key[0] ?? ''))
    return id === undefined ? [] : [{ field: id, env: undefined, variadic: false }]
  }
  return declared.flatMap(entry => {
    const name = typeof entry === 'string' ? entry : entry.field
    const field = fields.find(each => each.key.length === 1 && each.key[0] === name && each.type !== 'json' && each.type !== 'boolean')
    return field === undefined ? [] : [{ field, env: typeof entry === 'string' ? undefined : entry.env, variadic: field.repeated }]
  })
}

/**
 * Every exposed operation as a command, except where a hand-written command overrides it explicitly: one at the same
 * path (its table entry must name the operation), or one that lists it in `replaces` (`wake` replaces `wake.me`).
 */
const planCommands = (options: { readonly operations: ReadonlyArray<ExposedOperation>; readonly handWritten?: HandWritten }) => {
  const written = options.handWritten ?? handWritten()
  const exposed = new Set(options.operations.map(each => each.operation))
  return options.operations.flatMap((operation): ReadonlyArray<GeneratedCommand> => {
    const path = operation.cli?.path ?? pathOf(operation.operation)
    if ((operation.cli?.path === undefined && path.length < 2) || written.paths.has(path.join(' ')) || written.replaces.has(operation.operation)) return []
    const all = fieldsOf(operation.inputSchema)
    const confirm = all.find(field => field.confirm)
    const named = namedFields(
      operation,
      all.filter(field => !field.confirm),
    )
    const fields = named.fields
    const group = operation.operation.split('.')[0] ?? ''
    // A completion the exposure declares wins over the naming convention (`status` of backlog.move → backlog.list columns).
    const declared = (name: string | undefined) => (name === undefined ? undefined : operation.complete?.[name])
    const idLists = Object.fromEntries(
      fields.flatMap(field => {
        const [name] = field.key
        const listed = field.key.length === 1 ? declared(name)?.list : undefined
        const list =
          listed ??
          (field.key.length === 1 && field.type === 'string' && name !== undefined && idField.test(name) ? listFor({ group, field: name, exposed }) : undefined)
        return list === undefined ? [] : [[field.flag, list] as const]
      }),
    )
    const idRows = Object.fromEntries(
      fields.flatMap(field => {
        const rows = field.key.length === 1 ? declared(field.key[0])?.rows : undefined
        return rows === undefined ? [] : [[field.flag, rows] as const]
      }),
    )
    const positionals = positionalsOf(operation, fields)
    const aliases = (operation.cli?.aliases ?? []).filter(alias => !written.paths.has(alias.join(' ')))
    return [
      {
        path,
        aliases,
        exposed: operation,
        fields,
        flagAliases: named.flagAliases,
        positionals,
        positional: positionals[0]?.field,
        confirmKey: confirm?.key[0],
        destructive: operation.destructive || confirm !== undefined,
        idLists,
        idRows,
      },
    ]
  })
}

/** The title, or the description's first sentence: the one line help and `mao guide commands` list. */
const summaryOf = (command: GeneratedCommand) => {
  const text = command.exposed.title ?? command.exposed.description
  const end = text.search(/\.(?:\s|$)/u)
  return end === -1 ? text : text.slice(0, end + 1)
}

const jsonShape = (operationId: string) => `the operation's encoded output (\`mao ops describe ${operationId}\` has its schema)`

/** Table rows for the generated commands, so `mao guide commands`, completion and the REPL read them like the rest. */
const generatedEntries = (commands: ReadonlyArray<GeneratedCommand>): ReadonlyArray<CommandEntry> =>
  commands.map(command => ({
    path: command.path.join(' '),
    summary: summaryOf(command),
    target: { kind: 'operations', operations: [command.exposed.operation] },
    json: jsonShape(command.exposed.operation),
    generated: true,
    ...(command.positional !== undefined && command.idLists[command.positional.flag] !== undefined
      ? {
          complete: {
            list: command.idLists[command.positional.flag] ?? '',
            ...(command.idRows[command.positional.flag] === undefined ? {} : { rows: command.idRows[command.positional.flag] ?? '' }),
          },
        }
      : {}),
  }))

/** Exposed operations → command plan, and the table rows and help text that describe it. */
export const exposedPlan = { pathOf, handWritten, commands: planCommands, summaryOf, jsonShape, entries: generatedEntries }
