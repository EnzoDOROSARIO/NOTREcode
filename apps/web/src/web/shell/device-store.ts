import { Option, Schema } from 'effect'

/**
 * A value this browser keeps in `localStorage` under `key`, decoded with `schema`: the fallback when nothing is kept,
 * the storage is refused or the value is another shape. A write that storage refuses lasts until the page reloads.
 */
export const deviceStore = <S extends Schema.Codec<unknown, unknown>>(key: string, schema: S, fallback: S['Type']) => {
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema))
  return {
    read: (): S['Type'] => {
      try {
        return Option.getOrElse(decode(globalThis.localStorage.getItem(key) ?? ''), () => fallback)
      } catch {
        return fallback
      }
    },
    write: (value: S['Type']): void => {
      try {
        globalThis.localStorage.setItem(key, JSON.stringify(value))
      } catch {
        // No storage.
      }
    },
  }
}
