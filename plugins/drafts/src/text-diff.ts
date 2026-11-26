/**
 * The one edit that turns `before` into `after`: a common prefix and suffix around one replaced span. A client diffs its
 * field against the document it holds and applies the result as a CRDT transaction, and a server-side text operation
 * (`spaces` page writes) sends its own edit as the same delta, so both go through one diff.
 */
export const textDiff = (before: string, after: string) => {
  let start = 0
  const shorter = Math.min(before.length, after.length)
  while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) start += 1
  let end = 0
  while (end < shorter - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end += 1
  return { index: start, remove: before.length - start - end, insert: after.slice(start, after.length - end) }
}
