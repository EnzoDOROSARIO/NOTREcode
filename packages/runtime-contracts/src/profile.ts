import { Context, Effect, Option, Schema } from 'effect'

/**
 * An account a user profile declares, by reference only: the provider's official CLI profile or a `secret:ALIAS`, never a
 * credential. `@notrecode/ai-accounts` reconciles the active profile's declarations into the account store on first use.
 */
export const DeclaredAccount = Schema.Struct({
  /** `claude`, `codex`, `opencode`, `copilot` (official CLIs) or `api`. */
  provider: Schema.String,
  /** The account id `accounts.list` shows once the declaration is reconciled. */
  name: Schema.NonEmptyString,
  /** The identity the account must be signed in as: an email, an organization or a provider login. */
  expectedIdentity: Schema.optionalKey(Schema.NonEmptyString),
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
  'notrecode/runtime/RuntimeProfile',
) {}

/**
 * Where this boot keeps its files: the installation home, its data directory and the project it serves. What a plugin needs
 * to reach a file beside the database (a config or profile it must migrate, state it keeps across restarts) without
 * importing `@notrecode/runtime`, which depends on every plugin. Read it with `Effect.serviceOption`: a kernel built
 * without a runtime still sets up.
 */
export class RuntimeLocations extends Context.Service<
  RuntimeLocations,
  { readonly home: string; readonly dataDir: string; readonly project: string | null } | null
>()('notrecode/runtime/RuntimeLocations') {}

/** A setup that keeps files under the installation home ran outside a runtime (a bare test kernel): a wiring mistake. */
class RuntimeHomeMissing extends Schema.TaggedError<RuntimeHomeMissing>()('RuntimeHomeMissing', { message: Schema.String, hint: Schema.String }) {}

/**
 * The installation home of the runtime a setup runs under, for a plugin that keeps files beside the database (a
 * supervisor, a git cache). A setup outside a runtime (a bare test kernel) has none, which is a wiring mistake: it dies.
 */
export const runtimeHome: Effect.Effect<string> = Effect.flatMap(Effect.serviceOption(RuntimeLocations), locations => {
  const home = Option.getOrNull(locations)?.home
  return home === undefined
    ? Effect.die(
        new RuntimeHomeMissing({
          message: 'this plugin keeps files under the installation home, and its setup ran outside a notrecode runtime',
          hint: 'Set the plugin up inside a runtime (local() or server()), which provides RuntimeLocations.',
        }),
      )
    : Effect.succeed(home)
})
