import type { LayoutModel } from '@notrecode/docklayout/ui/model'
import { Option, Schema } from 'effect'

const key = 'notrecode.closed-tabs'
// An entry past this size stays reopenable in this page only, and `warning` says so: nothing is dropped.
const limit = 2 * 1024 * 1024
const warning = 'Closed tabs reached 2 MiB or device storage is unavailable. Reopen unsent drafts before reloading or leaving this window.'

// The window owns the index. Drafts stay in the device draft store, never in the layout document.
const read = (schema: typeof LayoutModel.fields.closed) => (): LayoutModel['closed'] => {
  try {
    const raw = globalThis.sessionStorage?.getItem(key)
    return raw ? Option.getOrElse(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw), () => []) : []
  } catch {
    return []
  }
}

const save =
  (storedBytes: (draftKey: string) => number) =>
  (closed: LayoutModel['closed']): string | undefined => {
    try {
      if (closed.length === 0) {
        globalThis.sessionStorage.removeItem(key)
        return undefined
      }
      const kept = []
      let bytes = 2
      for (const entry of closed) {
        const draft = entry.draftKey === undefined ? 0 : storedBytes(entry.draftKey)
        const size = draft + new TextEncoder().encode(JSON.stringify(entry)).length + 1
        if (size + bytes > limit) continue
        kept.push(entry)
        bytes += size
      }
      globalThis.sessionStorage.setItem(key, JSON.stringify(kept))
      if (kept.length !== closed.length) return warning
    } catch {
      return warning
    }
    return undefined
  }

/** The closed tabs of this window, given the layout's shape of one and the size of a kept draft. */
export const ClosedTabs = {
  make: (options: { readonly schema: typeof LayoutModel.fields.closed; readonly storedBytes: (draftKey: string) => number }) => ({
    read: read(options.schema),
    save: save(options.storedBytes),
  }),
}
