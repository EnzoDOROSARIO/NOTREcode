import { Context, Schema } from 'effect'

/**
 * An account a user profile declares, by reference only: the provider's official CLI profile or a `secret:ALIAS`, never a
 * credential. `@maocode/ai-accounts` reconciles the active profile's declarations into the account store on first use.
 */
export const DeclaredAccount = Schema.Struct({
  /** `claude`, `codex`, `opencode`, `copilot` (official CLIs) or `api`. */
  provider: Schema.String,
  /** The account id `accounts.list` shows once the declaration is reconciled. */
  name: Schema.NonEmptyString,
  secret: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
})
export type DeclaredAccount = typeof DeclaredAccount.Type

/**
 * The user profile a generation was built for, `null` when none applies: what a plugin cannot read from the merged
 * configuration, such as the accounts a profile declares. Read it with `Effect.serviceOption` so a kernel built without a
 * runtime (a plugin's own tests) still sets up.
 */
export class RuntimeProfile extends Context.Service<RuntimeProfile, { readonly accounts: ReadonlyArray<DeclaredAccount> } | null>()(
  'maocode/runtime/RuntimeProfile',
) {}
