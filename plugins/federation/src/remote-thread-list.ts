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
  }
}
