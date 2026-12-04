import { Schema } from 'effect'

/**
 * The JSON Schema `format` a `secret:ALIAS` reference carries, so a settings form (web, TUI) knows a field holds a
 * reference without guessing from the setting's name: Effect's pattern checks do not reach the JSON Schema.
 */
export const secretReferenceFormat = 'secret-ref'

/** `secret:ALIAS`: a reference resolved by `Secrets` on the server side. The value never appears in config. */
export const SecretReference = Schema.String.check(
  Schema.isPattern(/^secret:[A-Za-z0-9_]+$/, { message: 'expected a secret reference such as "secret:CLI_TOKEN" (letters, digits, underscores)' }),
).annotate({ format: secretReferenceFormat })
