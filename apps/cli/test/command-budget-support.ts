import { Schema } from 'effect'
import { commandTable, type CommandEntry } from '../src/command-table.ts'
import { builtinOperations } from '../src/exposed/builtin-operations.gen.ts'
import { exposedPlan } from '../src/exposed/plan.ts'

/**
 * What both halves of the command budget read: which commands the table calls read-only, and the shape of the rows
 * `command-budget.json` holds. One module, so the completeness check and the measured sweep cannot disagree about
 * which commands are budgeted.
 */

export const budgetFile = new URL('./command-budget.json', import.meta.url)

export interface BudgetRow {
  readonly spawns: number
  readonly bytes: number
}

const BudgetRowSchema = Schema.Struct({ spawns: Schema.Number, bytes: Schema.Number })
export const TargetsSchema = Schema.Record(Schema.String, BudgetRowSchema)
export const KnownSlowSchema = Schema.Record(Schema.String, Schema.Struct({ row: BudgetRowSchema, since: Schema.String, debt: Schema.String }))
export const TolerantSchema = Schema.Record(
  Schema.String,
  Schema.Struct({ dimensions: Schema.Array(Schema.Literals(['spawns', 'bytes'])), why: Schema.String }),
)

/** The file as it is checked in, decoded once: a hand edit that breaks the shape fails here, not in a cast. */
export const BudgetsSchema = Schema.Struct({
  note: Schema.String,
  commands: TargetsSchema,
  targets: TargetsSchema,
  knownSlow: KnownSlowSchema,
  skipped: Schema.Record(Schema.String, Schema.String),
  tolerant: TolerantSchema,
})
export type DecodedBudgets = typeof BudgetsSchema.Type

/** The read-only flag of every exposed operation the shipped snapshot records. */
const readOnlyOperations = new Map(builtinOperations.map(operation => [operation.operation, operation.readOnly]))

/**
 * Every command this process lists without booting a runtime: the hand-written and statically contributed rows, plus the
 * `notre <group> <verb>` rows the shipped exposure snapshot generates.
 */
export const budgetTable: ReadonlyArray<CommandEntry> = [...commandTable, ...exposedPlan.entries(exposedPlan.commands({ operations: builtinOperations }))]

/** The operation ids of a command, empty for a local action. */
export const operationsOf = (entry: CommandEntry): ReadonlyArray<string> => (entry.target.kind === 'operations' ? entry.target.operations : [])

/**
 * The operations the shipped snapshot does not describe (a plugin a default installation does not expose): the budget
 * cannot tell whether one reads or writes, so the file says so instead of guessing.
 */
export const unknownOperations = (entry: CommandEntry): ReadonlyArray<string> =>
  operationsOf(entry).filter(operation => readOnlyOperations.get(operation) === undefined)

/**
 * A command whose every named operation is a read. A hand-written row may declare it when the snapshot cannot classify its
 * operations (`readOnly: true`, `tools.ids`): the row is the declaration, so the budget covers it like any other read. A
 * local command (a help screen, a store under the home) names no operation, so the budget file classifies it by path in
 * `skipped`.
 */
export const isReadOnlyCommand = (entry: CommandEntry): boolean =>
  entry.readOnly === true ||
  (entry.target.kind === 'operations' &&
    entry.target.operations.length > 0 &&
    entry.target.operations.every(operation => readOnlyOperations.get(operation) === true))
