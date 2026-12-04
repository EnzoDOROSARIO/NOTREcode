/**
 * Merging local threads with the remote threads this installation holds a capability for. Pure, no Effect: the
 * contribution in `plugin.ts` fetches and caches, this decides what one `threads.list` page contains.
 *
 * The cursor is the local store's own keyset (`${updatedAt}:${id}`, split at the first colon), so a cursor ending in an
 * owner-keyed `mao://…` id round-trips into the local store unchanged.
 */
export interface ThreadRow {
  readonly id: string
  readonly updatedAt: number
  readonly archivedAt: number | null
}

interface ThreadCursor {
  readonly updatedAt: number
  readonly id: string
}

/** One page as `threads.list` answers it. */
export interface ThreadPage<T extends ThreadRow> {
  readonly threads: ReadonlyArray<T>
  readonly next: string | null
  /** The page's threads nothing was ever sent in: the list groups them as drafts. A capability carries no count. */
  readonly empty: ReadonlyArray<string>
}

/** `undefined` when the cursor is absent or malformed: the store treats those as a first page. */
export const parseCursor = (raw: string | undefined): ThreadCursor | undefined => {
  if (raw === undefined) return undefined
  const separator = raw.indexOf(':')
  if (separator <= 0) return undefined
  const updatedAt = Number(raw.slice(0, separator))
  const id = raw.slice(separator + 1)
  if (!Number.isSafeInteger(updatedAt) || id.length === 0) return undefined
  return { updatedAt, id }
}

const after = (row: ThreadRow, cursor: ThreadCursor | undefined): boolean =>
  cursor === undefined || row.updatedAt < cursor.updatedAt || (row.updatedAt === cursor.updatedAt && row.id < cursor.id)

/** Newest first, ties broken by id descending — the order `threads.list` documents. */
const newestFirst = (left: ThreadRow, right: ThreadRow): number => right.updatedAt - left.updatedAt || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0)

/**
 * One page of local threads plus the held remote ones, as if one store held both: the remote rows after the cursor
 * (and non-archived unless asked), merged, sorted, cut at `limit`. `next` is set only when a row follows the page, and
 * it names the page's last row, local or remote.
 */
export const mergeThreadPages = <T extends ThreadRow>(options: {
  readonly local: ThreadPage<T>
  readonly remote: ReadonlyArray<T>
  readonly limit: number
  readonly cursor: string | undefined
  readonly includeArchived: boolean
}): ThreadPage<T> => {
  const cursor = parseCursor(options.cursor)
  const remote = options.remote.filter(row => (options.includeArchived || row.archivedAt === null) && after(row, cursor))
  const merged = [...options.local.threads, ...remote].sort(newestFirst)
  const page = merged.slice(0, options.limit)
  const last = page.at(-1)
  return {
    threads: page,
    next: (options.local.next !== null || merged.length > options.limit) && last !== undefined ? `${last.updatedAt}:${last.id}` : null,
    // Only the local store knows which of its rows are empty: a held remote thread arrives without a message count, so
    // it stays out of the drafts rather than being moved into them once its facts happen to land.
    empty: page.flatMap(row => (options.local.empty.includes(row.id) ? [row.id] : [])),
  }
}

/**
 * What one thread the peer holds through a capability looks like: matching it against a search, merging it into a
 * snapshot, and reading what a re-read changed. Pure, no Effect: `plugin.ts` fetches and caches the rows.
 */
export class SharedThread {
  /**
   * One line around the first match, with ellipses where it was cut: the same shape the local index's snippet has, so a
   * remote hit reads like a local one in a CLI or a palette row.
   */
  static snippet(options: { readonly text: string; readonly needle: string; readonly maxLength?: number }) {
    const maxLength = options.maxLength ?? 160
    const text = options.text.replace(/\s+/g, ' ').trim()
    const index = text.toLowerCase().indexOf(options.needle)
    if (index < 0) return text.length <= maxLength ? text : `${text.slice(0, maxLength)}…`
    const start = index > 60 ? index - 60 : 0
    const window = text.slice(start, start + maxLength)
    return `${start > 0 ? '…' : ''}${window}${start + maxLength < text.length ? '…' : ''}`
  }

  /**
   * A shared thread against a query: the owner's index is its own, so the match runs here over the title and the text of
   * the messages `messages.list` just returned. `undefined` when nothing contains the query; `matches` counts the entries
   * that matched, as the local index does.
   */
  static match(options: { readonly title: string; readonly messages: ReadonlyArray<string>; readonly query: string }) {
    const needle = options.query.toLowerCase()
    const matched = options.messages.filter(message => message.toLowerCase().includes(needle))
    const inTitle = options.title.toLowerCase().includes(needle)
    if (!inTitle && matched.length === 0) return undefined
    return {
      // The message first: a hit is usually about what was said, and the title is already in the row.
      snippet: SharedThread.snippet({ text: matched[0] ?? options.title, needle }),
      matches: matched.length + (inTitle ? 1 : 0),
    }
  }

  /** The snapshot a watch starts on: the local rows plus the held remote ones, newest first, archived hidden unless asked. */
  static snapshot<T extends ThreadRow>(options: {
    readonly local: ReadonlyArray<T>
    readonly remote: ReadonlyArray<T>
    readonly includeArchived: boolean
  }): ReadonlyArray<T> {
    return [...options.local, ...options.remote.filter(row => options.includeArchived || row.archivedAt === null)].sort(newestFirst)
  }

  /**
   * What one re-read of the shared threads changed for a watcher: the rows whose `updatedAt` is new since the last event
   * it published, and the ids that are gone (the capability was revoked, or the owner archived the thread).
   */
  static diff<T extends ThreadRow>(previous: ReadonlyMap<string, number>, next: ReadonlyArray<T>) {
    return {
      upserted: next.filter(row => previous.get(row.id) !== row.updatedAt),
      removed: [...previous.keys()].filter(id => !next.some(row => row.id === id)),
    }
  }
}
