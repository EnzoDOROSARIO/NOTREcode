import type { Schema } from 'effect'

/**
 * The codec a command's input is declared with, from the Schema a surface's action already carries. `shell-actions.ts`
 * and `apps/tui`'s `actions.ts` hold their inputs as `Schema.Top` -- what a form and a JSON Schema need -- while a
 * command decodes the raw value a driver sent, so the two meet here: one narrowing, in one place, instead of a cast on
 * every action. The decoded input is `Schema.Json`, the shape a log record and a replay file hold.
 *
 * A surface whose inputs are already concrete codecs calls `defineUiCommand` directly and never needs this.
 */
export const commandInput = (schema: Schema.Top): Schema.Codec<Schema.Json, unknown> => {
  // SAFETY: `Schema.Top` is every schema, and each one an action declares here decodes to a JSON value -- the input of a
  // UI command (a thread id, a file, a palette key) is JSON by construction, and `defineUiCommand` re-checks it at load.
  return schema as Schema.Codec<Schema.Json, unknown>
}
