import { Option, Schema } from 'effect'

/**
 * A composer `/` command a plugin contributes (`ComposerCommand` in `ui.contributions`) that a terminal can run: one
 * operation, whose string input values `{threadId}` name the open thread. A page command (`run: Page`) drives the web
 * page and has no terminal meaning, so a terminal never lists it. The narrow shape is decoded here so the REPL and the TUI
 * read the same declaration the web composer reads without importing the UI contracts.
 */
const ContributedSlash = Schema.Struct({
  _tag: Schema.Literal('ComposerCommand'),
  plugin: Schema.String,
  id: Schema.String,
  slash: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
  run: Schema.Struct({ _tag: Schema.Literal('Operation'), operation: Schema.String, input: Schema.Record(Schema.String, Schema.Json) }),
  needsThread: Schema.optionalKey(Schema.Boolean),
})
export type ContributedSlash = typeof ContributedSlash.Type

const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))
const decodeOne = Schema.decodeUnknownOption(ContributedSlash)

/** The terminal-runnable composer commands of a `ui.contributions` answer, in declared order; anything else is skipped. */
const read = (contributions: unknown): ReadonlyArray<ContributedSlash> =>
  Option.match(decodeList(contributions), { onNone: () => [], onSome: items => items.flatMap(item => Option.toArray(decodeOne(item))) })

/** It acts on the open thread: it says so, or its input names `{threadId}`. */
const needsThread = (command: ContributedSlash): boolean => command.needsThread === true || Object.values(command.run.input).includes('{threadId}')

/** The operation input with `{threadId}` filled; `null` while the command needs a thread and none is open. */
const input = (command: ContributedSlash, threadId: string | null): Record<string, Schema.Json> | null => {
  if (threadId === null && needsThread(command)) return null
  return Object.fromEntries(Object.entries(command.run.input).map(([key, value]) => [key, value === '{threadId}' ? threadId : value]))
}

/** The plugins' composer `/` commands as a terminal reads and runs them. */
export class ComposerCommands {
  static readonly read = read
  static readonly needsThread = needsThread
  static readonly input = input
}
