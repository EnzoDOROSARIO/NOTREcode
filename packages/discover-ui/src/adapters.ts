import type { Effect } from 'effect'
import { Schema } from 'effect'
import type * as Http from 'effect/http'

/**
 * The operations the shared components are driven by, as data contracts: the setup app and the in-app Discover view
 * implement them over their own channel (the local bridge, the kernel client), and tests implement them over a fake.
 * Nothing here knows about fetch, cookies, the CSRF header or a kernel, so a component never reaches a privileged path.
 */

/**
 * What a refused or failed call says: one line of what happened, one line of what to do next. This is the view's
 * contract — a component shows the two lines and never the error object — so a bridge failure and a notice the page
 * makes itself read the same.
 */
export const SetupFailure = Schema.Struct({ message: Schema.String, hint: Schema.String })
export type SetupFailure = typeof SetupFailure.Type

/**
 * A route the bridge did not answer as this page's schema describes: the transport failed, the status was a refusal this
 * page does not know, or the body was not the shape the build expects (a proxy or a dev server answering HTML). It is a
 * typed error rather than a plain JSON value, so a caller cannot read an unchecked answer as if it were the route's.
 */
export class SetupBridgeFailure extends Schema.TaggedError<SetupBridgeFailure>()('SetupBridgeFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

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

/**
 * The injected operations: one function per bridge route, each already decoded, each failing with a recovery. They carry
 * the `HttpClient` requirement instead of a host or a fetch of their own, so whoever mounts them provides the transport
 * once (the page's entry, `FetchHttpClient.layer`) and the routes decode against it.
 */
export interface SetupOperations {
  readonly state: () => Effect.Effect<SetupSnapshot, SetupBridgeFailure, Http.HttpClient.HttpClient>
  readonly review: (request: SetupReviewRequest) => Effect.Effect<SetupPreview, SetupBridgeFailure, Http.HttpClient.HttpClient>
  readonly apply: (planId: string) => Effect.Effect<SetupApplied, SetupBridgeFailure, Http.HttpClient.HttpClient>
  readonly saveSecret: (secret: SecretInput) => Effect.Effect<StoredSecret, SetupBridgeFailure, Http.HttpClient.HttpClient>
  /** Ends the session: the bridge stops, and the page says so instead of pretending to still be connected. */
  readonly finish: () => Effect.Effect<void, SetupBridgeFailure, Http.HttpClient.HttpClient>
}
