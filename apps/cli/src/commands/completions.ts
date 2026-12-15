import { type Command, CommandSpec } from 'effect/cli'
import { Effect, Option, Schema } from 'effect'
import { type ArgumentCompletion, type CommandEntry, commandTable } from '../command-table.ts'
import { cliErrors } from '../errors.ts'
import type { Generated } from '../exposed/commands.ts'
import { exposedPlan } from '../exposed/plan.ts'
import { Output } from '../output.ts'
import { type CliRuntimeOptions, withCliRuntime } from '../runtime.ts'
import { chapterNames } from './guide.ts'
import { ops } from './ops.ts'

const JsonRecord = Schema.Record(Schema.String, Schema.Unknown)
const UnknownList = Schema.Array(Schema.Unknown)
const Listed = Schema.Struct({ id: Schema.optionalKey(Schema.String), name: Schema.optionalKey(Schema.String) })
const listedId = <A>(element: A, singular: string): ReadonlyArray<string> => {
  const fields = Option.getOrUndefined(Schema.decodeUnknownOption(JsonRecord)(element))
  const own = fields?.[`${singular}Id`]
  if (typeof own === 'string') return [own]
  const listed = Option.getOrUndefined(Schema.decodeUnknownOption(Listed)(element))
  const id = listed?.id ?? listed?.name
  return id === undefined ? [] : [id]
}

/**
 * Ids an exposed list operation returns: its output is an array, or an object whose first array holds the rows; each
 * row's `id` (or `<singular>Id`, or `name`). `rowsPath`, when the exposure names it, is the dotted path to the rows
 * (`columns` in backlog.list). The output is read as data, so nothing here imports the plugin that produced it.
 */
const idsOf = (options: { readonly operationId: string; readonly output: unknown; readonly rowsPath?: string | undefined }) => {
  const singular = (options.operationId.split('.')[0] ?? '').replace(/s$/u, '')
  const asArray = Schema.decodeUnknownOption(UnknownList)
  const asRecord = Schema.decodeUnknownOption(JsonRecord)
  const output = (options.rowsPath ?? '')
    .split('.')
    .filter(segment => segment !== '')
    .reduce<unknown>((value, segment) => Option.getOrUndefined(asRecord(value))?.[segment], options.output)
  const fields = Option.getOrUndefined(asRecord(output))
  const rows = Option.getOrElse(asArray(output), () =>
    Option.getOrElse(Option.firstSomeOf(Object.values(fields ?? {}).map(value => asArray(value))), (): ReadonlyArray<unknown> => []),
  )
  return rows.flatMap(row => listedId(row, singular))
}

/** An exposed list operation read at its id: boots the full profile, since a plugin may provide the list. */
const listIds = (operationId: string, rowsPath?: string) =>
  withCliRuntime(({ kernel }) => kernel.invokeEncoded(operationId, {}).pipe(Effect.map(output => idsOf({ operationId, output, rowsPath }))))

/**
 * A list the core profile serves, read at its operation id: threads and runs need storage, so only these completions
 * boot a runtime. An installation that turns the plugin off answers nothing — no candidate, never a failure in the
 * user's prompt line — which is what a hand-written command would otherwise import the plugin to find out.
 */
const coreIds = (options: { readonly operationId: string; readonly input: Schema.Json; readonly own: CliRuntimeOptions }) =>
  withCliRuntime(
    ({ kernel }) => kernel.invokeEncoded(options.operationId, options.input).pipe(Effect.map(output => idsOf({ operationId: options.operationId, output }))),
    options.own,
  ).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

const threadIds = coreIds({ operationId: 'threads.list', input: { limit: 50 }, own: { capabilities: [], pluginLoad: 'off' } })

const runIds = coreIds({ operationId: 'runs.list', input: { limit: 50 }, own: { capabilities: [], pluginLoad: 'off' } })

/** Agent ids come from the agent-loop settings; only `notre __complete agents show` boots that one capability. */
const agentIds = coreIds({ operationId: 'agents.list', input: {}, own: { capabilities: ['agent-loop'], pluginLoad: 'off' } })

const argumentCandidates = (completion: ArgumentCompletion) => {
  if (typeof completion === 'object') return listIds(completion.list, completion.rows)
  switch (completion) {
    case 'operation':
      return ops.operationIds
    case 'thread':
      return threadIds
    case 'run':
      return runIds
    case 'agent':
      return agentIds
    case 'shell':
      return Effect.succeed(['bash', 'zsh', 'fish'])
    case 'chapter':
      return Effect.succeed(chapterNames)
    case 'group':
      return Effect.succeed([])
  }
}

/** Flags whose value is an id get live candidates (generated commands name their list operation); choice flags list their literals. */
const flagValueCandidates = (
  flag: CommandSpec.Flag,
  lists: { readonly idLists: Readonly<Record<string, string>>; readonly idRows: Readonly<Record<string, string>> },
) => {
  if (flag.type._tag === 'Choice') return Effect.succeed([...flag.type.values])
  if (flag.name === 'resume') return threadIds
  const list = lists.idLists[flag.name]
  if (list !== undefined) return listIds(list, lists.idRows[flag.name])
  return Effect.succeed<ReadonlyArray<string>>([])
}

const flagNames = (flag: CommandSpec.Flag) => [`--${flag.name}`, ...flag.aliases.map(alias => (alias.length === 1 ? `-${alias}` : `--${alias}`))]

/**
 * Flags the bare-prompt mode (`notre -p`) reads before any command parses, so the tree declares none of them: the headless
 * settings are read from argv itself (`settings.ts`), which is why `--output-format` completes nothing from the spec.
 */
const promptFlagValues = new Map([['--output-format', ['text', 'json', 'stream-json']]])

const findFlag = (spec: CommandSpec.Spec, token: string): CommandSpec.Flag | undefined =>
  spec.flags.find(flag => !flag.hidden && flagNames(flag).includes(token.split('=')[0] ?? token))

/**
 * Candidates for the last word, given the words before it. Walks the command tree with the same spec effect/cli parses
 * with, so completion and parsing cannot disagree; positional candidates come from the command table.
 */
const candidates = (options: {
  readonly command: Command.Command.Any
  readonly words: ReadonlyArray<string>
  readonly generated: Generated
  readonly letters?: ((path: ReadonlyArray<string>) => ReadonlyArray<string>) | undefined
}) =>
  Effect.gen(function* () {
    const entries: ReadonlyArray<CommandEntry> = [...commandTable, ...exposedPlan.entries(options.generated.commands)]
    const commandEntry = (path: string) => entries.find(entry => entry.path === path)
    const words = options.words.length === 0 ? [''] : options.words
    const current = words[words.length - 1] ?? ''
    const before = words.slice(0, -1)
    const root = options.command
    const specAt = (path: ReadonlyArray<string>) => CommandSpec.resolve(root, path)
    let path: Array<string> = [root.name]
    let positional = 0
    let pendingFlag: CommandSpec.Flag | undefined
    let pendingPrompt: ReadonlyArray<string> | undefined
    for (const word of before) {
      const spec = Option.getOrUndefined(specAt(path))
      if (spec === undefined) break
      if (pendingFlag !== undefined || pendingPrompt !== undefined) {
        pendingFlag = undefined
        pendingPrompt = undefined
        continue
      }
      if (word.startsWith('-')) {
        const prompt = promptFlagValues.get(word.split('=')[0] ?? word)
        if (prompt !== undefined && !word.includes('=')) {
          pendingPrompt = prompt
          continue
        }
        const flag = findFlag(spec, word)
        if (flag !== undefined && flag.type._tag !== 'Boolean' && !word.includes('=')) pendingFlag = flag
        continue
      }
      const sub = positional === 0 ? spec.subcommands.find(candidate => candidate.name === word || candidate.alias === word) : undefined
      if (sub !== undefined) {
        path = [...path, sub.name]
        continue
      }
      positional += 1
    }
    const spec = Option.getOrUndefined(specAt(path))
    if (spec === undefined) return []
    const matching = (values: ReadonlyArray<string>) => values.filter(value => value.startsWith(current))
    const here = path.slice(1).join(' ')
    const command = options.generated.commands.find(each => each.path.join(' ') === here)
    if (pendingPrompt !== undefined) return matching(pendingPrompt)
    if (pendingFlag !== undefined) return matching(yield* flagValueCandidates(pendingFlag, { idLists: command?.idLists ?? {}, idRows: command?.idRows ?? {} }))
    if (current.startsWith('-')) return matching(spec.flags.filter(flag => !flag.hidden).flatMap(flagNames))
    if (positional === 0 && spec.subcommands.length > 0) {
      // A word's declared alias is offered beside it (`list` and `l`): it parses, so completing it is not a guess. A letter
      // this installation configured (`cli.aliases`) is offered the same way, from the table the parser expands with.
      const configured = options.letters?.(path.slice(1)) ?? []
      const subcommands = spec.subcommands.filter(sub => !sub.unlisted).flatMap(sub => (sub.alias === undefined ? [sub.name] : [sub.name, sub.alias]))
      const words = [...new Set([...subcommands, ...configured])]
      const entry = commandEntry(path.slice(1).join(' '))
      const extra = entry?.complete === undefined || path.length === 1 ? [] : yield* argumentCandidates(entry.complete)
      return matching([...words, ...extra])
    }

    const entry = commandEntry(path.slice(1).join(' '))
    if (entry?.complete === undefined || positional > 0) return []
    return matching(yield* argumentCandidates(entry.complete))
  }).pipe(Effect.mapError(cliErrors.renderError))

const printCandidates = Effect.fn('print candidates')(function* (options: {
  readonly command: Command.Command.Any
  readonly words: ReadonlyArray<string>
  readonly generated: Generated
  /** The letters that work under a command path (`cli.aliases`), offered beside the real names. */
  readonly letters?: ((path: ReadonlyArray<string>) => ReadonlyArray<string>) | undefined
}) {
  const out = yield* Output
  // A completion must never print an error into the user's prompt line: no candidates instead.
  const found = yield* candidates(options).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  for (const candidate of found) yield* out.line(candidate)
})

/** The candidates `notre __complete` prints (the scripts that call it are in `completion-scripts.ts`). */
export const completions = { printCandidates }
