/** Split a queue into pages of at most `size` items, the last page holding the remainder. */
export const pages = (items, size) => {
  const out = []
  for (let index = 0; index + size <= items.length; index += size) out.push(items.slice(index, index + size))
  return out
}
