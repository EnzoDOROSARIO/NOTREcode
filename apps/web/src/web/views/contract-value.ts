import { Schema } from 'effect'

/**
 * A value an operation's contract already decoded, held in a Model or a Message without that contract's Schema, so the
 * contract stays in the lazy chunk that calls the operation instead of the first load (plans/17 WB7). Only
 * `client.invoke` / `client.stream` produce such values (the transport decodes every answer against the real contract
 * once); the page never builds one from raw input. The Model's JSON form (Foldkit's hot-reload preservation) is the
 * value itself.
 */
export const contractValue = <T extends object>(title: string) =>
  Schema.declare((input: unknown): input is T => typeof input === 'object' && input !== null, { title })
