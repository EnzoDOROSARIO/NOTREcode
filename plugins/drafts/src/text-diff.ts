/**
 * The one edit that turns `before` into `after`: a common prefix and suffix around one replaced span. A client diffs its
 * field against the document it holds and applies the result as a CRDT transaction, and a server-side text operation
 * (`spaces` page writes) sends its own edit as the same delta, so both go through one diff.
 *
 * The offsets are UTF-16 ones because `Y.Text` inserts and deletes by UTF-16 index, but an edit boundary never splits a
 * surrogate pair: Yjs encodes text as UTF-8, and half a code point reaches the other replica as U+FFFD, leaving the two
 * replicas with different bodies that no later edit reconciles. So the scan stops on the code point it straddles.
 */

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

/** `index` falls between the two units of one code point: an edit placed there would carry or remove half of it. */
const splitsPair = (text: string, index: number) =>
  index > 0 && index < text.length && isHighSurrogate(text.charCodeAt(index - 1)) && isLowSurrogate(text.charCodeAt(index))

export const textDiff = (before: string, after: string) => {
  let start = 0
  const shorter = Math.min(before.length, after.length)
  while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) start += 1
  let end = 0
  while (end < shorter - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end += 1
  // Both scans only ever move outward from an equal run, so moving each boundary back onto its code point keeps the prefix
  // and the suffix apart: the replaced span grows, never inverts.
  if (splitsPair(before, start)) start -= 1
  if (splitsPair(before, before.length - end) || splitsPair(after, after.length - end)) end -= 1
  return { index: start, remove: before.length - start - end, insert: after.slice(start, after.length - end) }
}
