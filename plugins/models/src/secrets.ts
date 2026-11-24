import { Config, Context, Effect, Layer, Redacted, Schema } from 'effect'

const prefix = 'secret:'

// audit-justified error-hint: `message` says what to set so the reference resolves
export class SecretMissing extends Schema.TaggedError<SecretMissing>()('SecretMissing', {
  reference: Schema.String,
  /** What to set so the reference resolves. Never contains a secret value. */
  message: Schema.String,
}) {}

export interface SecretsShape {
  /** Resolves a `secret:ALIAS` reference. Values stay `Redacted` so logs, spans and errors print `<redacted>`. */
  readonly resolve: (reference: string) => Effect.Effect<Redacted.Redacted<string>, SecretMissing>
}

/** Credential lookup. The entry point provides one implementation; plugins only ever hold references. */
export class Secrets extends Context.Service<Secrets, SecretsShape>()('maocode/Secrets') {}

const aliasOf = (reference: string): string | undefined =>
  reference.startsWith(prefix) && reference.length > prefix.length ? reference.slice(prefix.length) : undefined

/**
 * `secret:ALIAS` reads the `ALIAS` variable from the current `ConfigProvider` (the process environment by default), so the
 * same code reads `.env` files or a test provider when the entry point installs one.
 */
export const envSecrets: Layer.Layer<Secrets> = Layer.succeed(Secrets, {
  resolve: reference => {
    const alias = aliasOf(reference)
    if (alias === undefined)
      // The value may be a key pasted where a reference belongs: never echo it.
      return Effect.fail(new SecretMissing({ reference: '<not a reference>', message: 'expected a secret reference; write it as secret:ENV_VAR_NAME' }))
    return Config.Redacted(alias).pipe(
      Effect.filterOrFail(
        value => Redacted.value(value).length > 0,
        () => new SecretMissing({ reference, message: `${alias} is empty; set it in the environment` }),
      ),
      Effect.catchTag('ConfigError', () => Effect.fail(new SecretMissing({ reference, message: `${alias} is not set; export ${alias}=… before starting` }))),
    )
  },
})
