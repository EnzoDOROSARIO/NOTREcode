import { Config, ConfigProvider, Context, Effect, Layer, type Redacted, Schema } from 'effect'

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
const secretVariable = (ref: string, mapping: Readonly<Record<string, string>>) => {
  const alias = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref
  return mapping[alias] ?? `MAOCODE_SECRET_${alias.toUpperCase()}`
}

/**
 * Secrets from the environment, read through Effect's `ConfigProvider` (process env by default; tests provide their
 * own). The provider is captured once, so `resolve` needs nothing from its caller.
 */
export const layerEnvSecrets = (options: { readonly mapping?: Readonly<Record<string, string>> } = {}) =>
  Layer.effect(
    Secrets,
    Effect.map(Effect.service(ConfigProvider.ConfigProvider), provider => ({
      resolve: (ref: string) => {
        const variable = secretVariable(ref, options.mapping ?? {})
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
      },
    })),
  )
