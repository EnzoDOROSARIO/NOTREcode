import type { Effect } from 'effect'
import { Schema } from 'effect'

/**
 * The operations the shared components are driven by, as data contracts: the setup app and the in-app Discover view
 * implement them over their own channel (the local bridge, the kernel client), and tests implement them over a fake.
 * Nothing here knows about fetch, cookies, the CSRF header or a kernel, so a component never reaches a privileged path.
 */

/** What a refused or failed call says: one line of what happened, one line of what to do next. */
export const SetupFailure = Schema.Struct({ message: Schema.String, hint: Schema.String })
export type SetupFailure = typeof SetupFailure.Type

const SetupTarget = Schema.Literals(['installation', 'profile'])

/** The installation as the bridge reports it: a pending config diff and the named profiles, opaque JSON on purpose. */
export const SetupSnapshot = Schema.Struct({ diff: Schema.Json, profiles: Schema.NullOr(Schema.Json) })
export type SetupSnapshot = typeof SetupSnapshot.Type

/** The change to preview: an installation config document or a profile file, exactly as the builder made it. */
const SetupReviewRequest = Schema.Struct({ target: SetupTarget, document: Schema.Json, use: Schema.optionalKey(Schema.Boolean) })
type SetupReviewRequest = typeof SetupReviewRequest.Type

/** What a review answers: the plan to apply, and the preview it was reviewed against. */
export const SetupPreview = Schema.Struct({ planId: Schema.String, preview: Schema.Json })
export type SetupPreview = typeof SetupPreview.Type

/** What an apply answers: the operations' own results, and the profile that became the default when one did. */
export const SetupApplied = Schema.Struct({ applied: Schema.Json, used: Schema.NullOr(Schema.Json) })
export type SetupApplied = typeof SetupApplied.Type

/** A key the person pasted: it travels once, from the input to the local bridge, and is never read back. */
export const SecretInput = Schema.Struct({
  value: Schema.NonEmptyString,
  alias: Schema.optionalKey(Schema.String),
  for: Schema.optionalKey(Schema.String),
  replace: Schema.optionalKey(Schema.Literal(true)),
})
export type SecretInput = typeof SecretInput.Type

/** What the store answers about a stored key: its reference and where it lives, never its value or its path. */
export const StoredSecret = Schema.Struct({ alias: Schema.String, reference: Schema.String, store: Schema.String })
export type StoredSecret = typeof StoredSecret.Type

/** The injected operations: one function per bridge route, each already decoded, each failing with a recovery. */
export interface SetupOperations {
  readonly state: () => Effect.Effect<SetupSnapshot, SetupFailure>
  readonly review: (request: SetupReviewRequest) => Effect.Effect<SetupPreview, SetupFailure>
  readonly apply: (planId: string) => Effect.Effect<SetupApplied, SetupFailure>
  readonly saveSecret: (secret: SecretInput) => Effect.Effect<StoredSecret, SetupFailure>
  /** Ends the session: the bridge stops, and the page says so instead of pretending to still be connected. */
  readonly finish: () => Effect.Effect<void, SetupFailure>
}
