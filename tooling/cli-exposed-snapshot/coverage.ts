import { Effect, Schema } from 'effect'
import type { ExposedOperation } from '../../apps/cli/src/exposed/manifest.ts'
import type { BuiltinPlacement } from '../../apps/cli/src/exposed/plugin-state.ts'

/**
 * The exposed snapshot is one boot's own word: every enabled built-in that declares operations must appear in it. A boot
 * that contributes none for one of them writes a table where that plugin's commands vanish, and every later regen copies
 * the table it finds (`web-tools` once lost every row that way while it was enabled), so the generator refuses to write
 * one instead of shipping it.
 */

/** An enabled built-in declared operations, and not one of them reached the boot's exposure table. */
export class BuiltinOperationsMissing extends Schema.TaggedError<BuiltinOperationsMissing>()('BuiltinOperationsMissing', {
  /** The plugins whose declared operations the boot exposed none of, in catalogue order. */
  plugins: Schema.Array(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

/** Whether an operation falls under a declared prefix: `traces.*` covers `traces.list`, and `codemode.run` covers itself. */
const covers = (prefix: string, operation: string): boolean =>
  prefix.endsWith('.*') ? operation.startsWith(`${prefix.slice(0, -2)}.`) : operation === prefix || operation.startsWith(`${prefix}.`)

/**
 * Whether a plugin serves an operation: its recorded origin when the boot planned it, else the declared prefix it sits
 * under. Without an origin the prefix is the only evidence of who serves it; with one the prefix is no evidence at all
 * (`web.login` is `web-auth`'s while `web.*` is `web-tools`').
 */
const servedBy = (operation: ExposedOperation, placement: BuiltinPlacement): boolean =>
  operation.origin === undefined ? placement.operations.some(prefix => covers(prefix, operation.operation)) : operation.origin.plugin === placement.id

/** The enabled built-ins that declare operations and contributed none of them, in catalogue order. */
export const missingBuiltinOperations = (options: {
  readonly placements: ReadonlyArray<BuiltinPlacement>
  readonly operations: ReadonlyArray<ExposedOperation>
}): ReadonlyArray<BuiltinPlacement> =>
  options.placements.filter(
    placement => placement.enabled && placement.operations.length > 0 && !options.operations.some(operation => servedBy(operation, placement)),
  )

/** Refuses a snapshot that lost an enabled built-in's operations, naming every plugin it lost. */
export const requireBuiltinOperations = (options: {
  readonly placements: ReadonlyArray<BuiltinPlacement>
  readonly operations: ReadonlyArray<ExposedOperation>
}): Effect.Effect<void, BuiltinOperationsMissing> => {
  const missing = missingBuiltinOperations(options)
  if (missing.length === 0) return Effect.void
  return Effect.fail(
    new BuiltinOperationsMissing({
      plugins: missing.map(placement => placement.id),
      message: `${missing.map(placement => `${placement.id} (${placement.operations.join(', ')})`).join(', ')} enabled and declares operations, but this boot exposed none of them: writing the snapshot would lose those commands.`,
      hint: 'Find what kept the plugin from contributing (its setup, its manifest, an enabledWhen the boot read wrong), then run node --run regen -- --only cli-exposed.',
    }),
  )
}
