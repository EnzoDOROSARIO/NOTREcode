import { Option, Schema } from 'effect'

/**
 * Where this device last started a thread: the folder and the machine the new-thread page starts from next time. Kept in
 * this browser, never taken from the server's own folder (owner, 2026-12-04: "the web never assumes a folder"). Where the
 * thread works in that folder is the folder's own choice (`workspaces.startDefault`). A browser that refuses storage
 * starts from no folder on this machine.
 */

const key = 'notrecode.newThread'

const Remembered = Schema.Struct({ project: Schema.String, host: Schema.String })
export type RememberedStart = typeof Remembered.Type

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Remembered))
const encode = Schema.encodeSync(Schema.fromJsonString(Remembered))

const nothing: RememberedStart = { project: '', host: '' }

/** The folder and machine this device chose last; no folder on this machine when it chose none. */
export const readStart = (): RememberedStart => {
  try {
    const text = globalThis.localStorage?.getItem(key) ?? null
    return text === null ? nothing : Option.getOrElse(decode(text), () => nothing)
  } catch {
    return nothing
  }
}

export const writeStart = (start: RememberedStart) => {
  try {
    globalThis.localStorage?.setItem(key, encode(start))
  } catch {
    // Storage refused: the choice lasts as long as this page.
  }
}
