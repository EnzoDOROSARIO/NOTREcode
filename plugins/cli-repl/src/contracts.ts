import { Schema } from 'effect'

/** The REPL has no settings of its own yet: its keys, history and slash table are the terminal's. */
export const CliReplOptions = Schema.Struct({})
export type CliReplOptions = typeof CliReplOptions.Type
