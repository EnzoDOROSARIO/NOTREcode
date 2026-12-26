import { redactedArguments } from '@notrecode/threads/contracts'
import { Array, Record, Schema } from 'effect'
import type { FireRow, TriggerRow } from './trigger-reads.ts'

const said = 'a command'
const commandField = 'command'
/** The name `wake.me` gives a trigger it is given no name for: what it watches, cut at a length, so perhaps half a command. */
const armedName = /^(wake \S+ on (?:poll|script)) .*$/su
/** What a fire of a source that runs a command says of itself, also once the trigger watches something else. */
const commandReason = /^(?:would fire on |the )?(?:poll|script)(?:: | source stopped)/u

const isList = (value: Schema.Json): value is ReadonlyArray<Schema.Json> => Array.isArray(value)
const textsIn = (value: Schema.Json): ReadonlyArray<string> => {
  if (typeof value === 'string') return value === '' ? [] : [value]
  return isList(value) ? value.flatMap(textsIn) : []
}
/** The command lines a source or an action holds, wherever its field for one is. */
const commandsIn = (value: Schema.Json): ReadonlyArray<string> => {
  if (value === null || typeof value !== 'object') return []
  if (isList(value)) return value.flatMap(commandsIn)
  return Object.entries(value).flatMap(([field, each]) => (field === commandField ? textsIn(each) : commandsIn(each)))
}
/** What names something to run: a command line, or the executable a source starts in place of its own. */
const runFields = new Set([commandField, 'executable', 'gh'])
/**
 * The operations that start a program or a shell, or type into one, whatever field its text is in; and those that set
 * another trigger or a run going, which may do so.
 */
const programs = new Set<Schema.Json>([
  'codemode.run',
  'federation.spread',
  'fleet.run',
  'pools.execute',
  'pools.use',
  'processes.input',
  'processes.restart',
  'processes.start',
  'runs.start',
  'secrets.run',
  'shell.run',
  'terminal.input',
  'terminal.open',
  'terminal.run',
  'triggers.enable',
  'triggers.fire',
  'workers.remote.run',
])
/** The operations that make the call their input names. */
const callers = new Set<Schema.Json>(['envelopes.invoke', 'peers.ask', 'peers.call', 'tools.call', 'web.serverInvoke'])
const isTemplate = Schema.is(Schema.String.check(Schema.isPattern(/\{\{.*\}\}/su)))
/** An action that names its operation only when it fires may start any of them. A run's kind is named as its operation is. */
const startsProgram = ({ _tag, kind, operation, operationId, input }: { readonly [field: string]: Schema.Json }) =>
  [operation, operationId, ...(_tag === 'StartRun' ? [kind] : [])].some(
    id => id !== undefined && ((callers.has(id) && isTemplate(input)) || programs.has(id) || isTemplate(id)),
  )
const runsSomething = (value: Schema.Json): boolean => {
  if (value === null || typeof value !== 'object') return false
  if (isList(value)) return value.some(runsSomething)
  return startsProgram(value) || Object.entries(value).some(([field, each]) => (runFields.has(field) && textsIn(each).length > 0) || runsSomething(each))
}
const withoutCommands = (value: Schema.Json): Schema.Json => {
  if (value === null || typeof value !== 'object') return value
  if (isList(value)) return value.map(withoutCommands)
  return Record.map(value, (each, field) => (field === commandField ? redactedArguments : withoutCommands(each)))
}
const commandsOf = ({ source, action }: TriggerRow) => [...commandsIn(source), ...commandsIn(action)]
const isArmedName = Schema.is(Schema.String.check(Schema.isPattern(armedName)))

/** What a trigger and its fires say to who may not know the command it runs: that there is one, and everything else. */
export class WatchedCommands {
  static readonly inTrigger = (row: TriggerRow) => commandsOf(row).length > 0 || isArmedName(row['name'])

  /** Whether whoever sets the trigger up has a command run for them, each time it looks or fires. */
  static readonly runsIn = ({ source, action }: Pick<TriggerRow, 'source' | 'action'>) => runsSomething(source) || runsSomething(action)

  /** Whether a fire runs one; what the source runs, it runs by itself. */
  static readonly runsInAction = ({ action }: Pick<TriggerRow, 'action'>) => runsSomething(action)

  static readonly inFire = (fire: FireRow, trigger: TriggerRow | undefined) =>
    (trigger !== undefined && commandsOf(trigger).length > 0) ||
    isArmedName(fire['triggerName']) ||
    (typeof fire['reason'] === 'string' && commandReason.test(fire['reason']))

  static readonly hideInTrigger = (row: TriggerRow): TriggerRow => {
    const commands = commandsOf(row)
    const words = <Value>(value: Value) =>
      typeof value === 'string' ? commands.reduce<string>((text, command) => text.replaceAll(command, said), value.replace(armedName, `$1 ${said}`)) : value
    return {
      ...Record.map(row, (value, field) => (field === 'name' || field === 'title' || field === 'summary' ? words(value) : value)),
      source: withoutCommands(row.source),
      action: withoutCommands(row.action),
    }
  }

  /** What the command printed is in the event, the reason and what the action made of it. */
  static readonly hideInFire = (fire: FireRow, trigger: TriggerRow | undefined): FireRow => ({
    ...fire,
    triggerName: trigger === undefined ? said : WatchedCommands.hideInTrigger(trigger)['name'],
    reason: 'this trigger runs a command: whoever may approve in its thread sees why',
    dedupKey: null,
    event: { key: null, subject: null, summary: said, data: {} },
    result: null,
  })
}
