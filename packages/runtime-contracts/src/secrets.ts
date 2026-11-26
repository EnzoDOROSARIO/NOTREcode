import { defineOperation } from '@maocode/kernel'
import { Config, ConfigProvider, Context, Effect, Layer, type Redacted, Schema } from 'effect'

// audit-justified error-hint: `message` names the variable to export and the config key to change
export class SecretNotFound extends Schema.TaggedError<SecretNotFound>()('SecretNotFound', {
  ref: Schema.String,
  variable: Schema.String,
  message: Schema.String,
}) {}

export interface SecretsShape {
  /** Resolves a `secret:ALIAS` reference. The value stays `Redacted`: it prints as `<redacted>` in logs, JSON and errors. */
  readonly resolve: (ref: string) => Effect.Effect<Redacted.Redacted<string>, SecretNotFound>
}

/** Credentials by reference. The runtime's implementation is the one every plugin uses (models, transport tokens, tools). */
export class Secrets extends Context.Service<Secrets, SecretsShape>()('maocode/runtime/Secrets') {}

const prefix = 'secret:'

/** The environment variable a reference reads: the alias's mapping, else `MAOCODE_SECRET_<ALIAS>` (upper-cased). */
export const secretVariable = (ref: string, mapping: Readonly<Record<string, string>>) => {
  const alias = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref
  return mapping[alias] ?? `MAOCODE_SECRET_${alias.toUpperCase()}`
}

/**
 * Secrets from the environment, read through Effect's `ConfigProvider` (process env by default; tests provide their
 * own). The provider is captured once, so `resolve` needs nothing from its caller.
 */
export const layerEnvSecrets = (
  options: {
    /** `secrets` from the installation config; an effect is read per resolve, so the runtime can change it live. */
    readonly mapping?: Readonly<Record<string, string>> | Effect.Effect<Readonly<Record<string, string>>>
  } = {},
) =>
  Layer.effect(
    Secrets,
    Effect.map(Effect.service(ConfigProvider.ConfigProvider), provider => ({
      resolve: (ref: string) =>
        Effect.flatMap(Effect.isEffect(options.mapping) ? options.mapping : Effect.succeed(options.mapping ?? {}), mapping => {
          const variable = secretVariable(ref, mapping)
          return Config.Redacted(variable)
            .parse(provider)
            .pipe(
              Effect.mapError(
                () =>
                  new SecretNotFound({
                    ref,
                    variable,
                    message: `${ref} is not set: export ${variable} in the server's environment, or map the alias to another variable under "secrets" in the installation config.json`,
                  }),
              ),
              Effect.withSpan('secret resolve', { attributes: { ref } }),
            )
        }),
    })),
  )

/**
 * One place a `secret:ALIAS` reference is written. The name only: the value lives in the server's environment, never in
 * a config document or a database row.
 */
export const SecretUse = Schema.Struct({
  /** The alias the reference names (`secret:VAPID` is `VAPID`). */
  alias: Schema.NonEmptyString,
  /** `installation`, `project`, `profile:<name>`, or `accounts`. */
  source: Schema.NonEmptyString,
  /** The dotted path inside that document (`plugins.builtin.inbox.config.webPush.vapidKey`, `server.tokens[0].token`), or `accounts.<id>`. */
  where: Schema.NonEmptyString,
})
export type SecretUse = typeof SecretUse.Type

/**
 * A place that could not be read, so its references are unknown: a broken config document, an unreadable profile
 * directory, an accounts store that failed. Reported next to the references, never folded into "nothing referenced".
 */
export const SecretSourceProblem = Schema.Struct({
  /** `installation`, `project`, `profile:<name>`, `profiles` or `accounts`. */
  source: Schema.NonEmptyString,
  problem: Schema.NonEmptyString,
  /** What to change or run so the place can be read again. */
  hint: Schema.NonEmptyString,
})
export type SecretSourceProblem = typeof SecretSourceProblem.Type

export const SecretReferences = Schema.Struct({ uses: Schema.Array(SecretUse), problems: Schema.Array(SecretSourceProblem) })
export type SecretReferences = typeof SecretReferences.Type

/**
 * `secrets.references`: every reference the configuration and the loaded plugins hold, flattened. Internal: it is the
 * seam other plugins append to, while people and agents read the answer through `secrets.list`.
 */
export const secretsReferences = defineOperation({
  id: 'secrets.references',
  kind: 'query',
  description:
    'Every secret:ALIAS reference the configuration documents and the loaded plugins hold, with where it is written, and every place that could not be read. A plugin-to-plugin seam: a plugin that stores references outside the configuration appends its own with a finalize contribution. Read-only.',
  input: Schema.Struct({}),
  output: SecretReferences,
})

/** Whether the server's environment can resolve an alias's variable right now. */
const SecretState = Schema.Literals(['set', 'missing'])

/** Where one alias is referenced: the alias itself is the entry it belongs to. */
const SecretPlace = Schema.Struct({
  /** `installation`, `project`, `profile:<name>`, or `accounts`. */
  source: Schema.NonEmptyString,
  where: Schema.NonEmptyString,
})

/** One alias: the variable it resolves from, whether that variable is set, and every place the alias is referenced. */
export const SecretEntry = Schema.Struct({
  alias: Schema.NonEmptyString,
  /** The environment variable the alias reads: the `secrets` mapping's name, else `MAOCODE_SECRET_<ALIAS>`. */
  variable: Schema.NonEmptyString,
  state: SecretState,
  uses: Schema.Array(SecretPlace),
})
export type SecretEntry = typeof SecretEntry.Type

export const SecretsReport = Schema.Struct({ secrets: Schema.Array(SecretEntry), problems: Schema.Array(SecretSourceProblem) })
export type SecretsReport = typeof SecretsReport.Type

/**
 * The secrets browser (VISION §13.12): aliases, their variable names, whether each is set, and where each is used. A
 * value, its length and a hash are never part of it, so the answer is safe to show, log or export.
 */
export const secretsList = defineOperation({
  id: 'secrets.list',
  kind: 'query',
  description:
    'Every secret:ALIAS the configuration and plugins reference, where, and whether its variable is set on the server, plus every place that could not be read with how to fix it. Never returns a value, its length or a hash. Read-only.',
  input: Schema.Struct({}),
  output: SecretsReport,
})
