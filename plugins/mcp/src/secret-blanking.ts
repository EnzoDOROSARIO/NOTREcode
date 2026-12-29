import { Option, Record, Redacted, type Schema } from 'effect'
import type { ServerConfig } from './contracts/servers.ts'

const uriDecoded = Option.liftThrowable(decodeURIComponent)

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const isJsonArray = (value: Schema.Json): value is ReadonlyArray<Schema.Json> => Array.isArray(value)

/** The values a server was given as secrets, and their removal from what the server answers before its caller reads it. */
export class SecretBlanking {
  static isSecretRef(value: string): boolean {
    return value.startsWith('secret:')
  }

  /**
   * The resolved values of the server's secret references, and the sign-in of its address as written, decoded and encoded
   * again: a server may echo any of the three. A malformed escape keeps the part as written.
   */
  static hiddenValues(config: ServerConfig, values: Record.ReadonlyRecord<string, Redacted.Redacted<string>>): ReadonlyArray<Redacted.Redacted<string>> {
    const transport = config.transport
    const fields = (transport._tag === 'Stdio' ? transport.env : transport.headers) ?? {}
    const stored = Object.entries(fields).flatMap(([key, value]) => {
      const resolved = values[key]
      return SecretBlanking.isSecretRef(value) && resolved !== undefined ? [resolved] : []
    })
    if (transport._tag === 'Stdio' || !URL.canParse(transport.url)) return stored
    const url = new URL(transport.url)
    const signIn = [url.username, url.password]
      .filter(part => part !== '')
      .flatMap(part => {
        const decoded = Option.getOrElse(uriDecoded(part), () => part)
        return [part, decoded, encodeURIComponent(decoded)]
      })
    return [...stored, ...signIn.map(part => Redacted.make(part))]
  }

  /**
   * Replaces every hidden value with `(hidden)` in one pass, longest first, in a text and in every string of a JSON value:
   * a short secret never matches inside the marker a longer one left.
   */
  static blanker(hidden: ReadonlyArray<Redacted.Redacted<string>>) {
    const values = [...new Set(hidden.map(Redacted.value).filter(value => value.length > 0))].sort((a, b) => b.length - a.length)
    const pattern = values.length === 0 ? undefined : new RegExp(values.map(escaped).join('|'), 'g')
    const text = (value: string) => (pattern === undefined ? value : value.replace(pattern, '(hidden)'))
    const json = (value: Schema.Json): Schema.Json => {
      if (typeof value === 'string') return text(value)
      if (isJsonArray(value)) return value.map(json)
      if (value === null || typeof value !== 'object') return value
      return Record.map(value, json)
    }
    return { text, json }
  }
}
