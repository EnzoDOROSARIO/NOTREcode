/**
 * A thread list row's key: a top row, and every row of a list that is not about projects, is keyed by the thread id.
 * In a list about projects a nested row is `<thread id>@<row key of the row it is under>`. A thread id never holds `@`,
 * so the thread id is what comes before the first `@`, and the rest names the row above it.
 */
export const makeRowKey = (threadId: string, under?: string): string => (under === undefined ? threadId : `${threadId}@${under}`)

/** The thread id a row key names: what comes before the first `@`, or the whole key. */
export const threadIdOfRowKey = (rowKey: string): string => {
  const at = rowKey.indexOf('@')
  return at === -1 ? rowKey : rowKey.slice(0, at)
}
