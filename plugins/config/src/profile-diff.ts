import { Schema } from 'effect'
import { ValueSource } from './contracts.ts'

/**
 * What `profiles.diff` answers, apart from `./profile-contracts.ts`: the TUI profiles screen decodes it, and the
 * operation file imports the runtime's profile Schemas, which the thin TUI bundle must not pull.
 */

/**
 * One thing a profile changes, against the defaults (or another profile): a `setting`, a `plugin` switch, its `theme` or
 * its `layout` preset (`key` is then `theme` / `layout`, and `null` means none chosen).
 */
export const ProfileDiffRow = Schema.Struct({
  kind: Schema.Literals(['setting', 'plugin', 'theme', 'layout']),
  key: Schema.String,
  plugin: Schema.String,
  value: Schema.Json,
  default: Schema.Json,
  /** What `against` gives for it; the default without `against`. */
  base: Schema.Json,
  baseSource: ValueSource,
})
export type ProfileDiffRow = typeof ProfileDiffRow.Type

/** `profiles.diff`: what one profile changes against the defaults, or against another profile (`against`). */
export const ProfileDiff = Schema.Struct({ name: Schema.String, against: Schema.NullOr(Schema.String), rows: Schema.Array(ProfileDiffRow), count: Schema.Int })
