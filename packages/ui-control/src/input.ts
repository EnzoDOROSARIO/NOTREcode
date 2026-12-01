import type { Schema } from 'effect'

/**
 * One side of a schema, kept only when it can be a JSON value: `unknown` (a `Schema.Top` a surface still holds) stays
 * accepted, and a known non-JSON side (a `Date`, a `Uint8Array`, a class) becomes `never`, so a call with one does not
 * compile.
 */
type JsonSide<Side> = unknown extends Side ? Side : Side extends Schema.Json ? Side : never

/**
 * A schema whose known decoded and encoded sides are both JSON: what a command sends, a log record holds and a replay
 * replays. A side that is `unknown` is not a known non-JSON side, so a surface that still holds its inputs as
 * `Schema.Top` passes; a `Date` input does not.
 */
type JsonSideOf<S extends Schema.Top> = [JsonSide<S['Type']>] extends [never] ? never : [JsonSide<S['Encoded']>] extends [never] ? never : unknown

/**
 * The codec a command's input is declared with, from the Schema a surface's action already carries. `shell-actions.ts`
 * and `apps/tui`'s `actions.ts` hold their inputs as `Schema.Top` -- what a form and a JSON Schema need -- while a
 * command decodes the raw value a driver sent, so the two meet here: one narrowing, in one place, instead of a cast on
 * every action. A schema with a known non-JSON side is refused at compile time, because a driver sends JSON and a replay
 * file holds JSON: such an input could never be answered by either.
 *
 * A surface whose inputs are already concrete codecs calls `defineUiCommand` directly and never needs this.
 */
export const commandInput = <S extends Schema.Top>(schema: S & JsonSideOf<S>): Schema.Codec<Schema.Json, unknown> => {
  // SAFETY: `JsonSideOf` refused every schema whose known decoded or encoded side is not JSON, so each one an action
  // declares here decodes to a JSON value (a thread id, a file, a palette key); `defineUiCommand` re-checks it at load.
  return schema as S & Schema.Codec<Schema.Json, unknown>
}
