/** The `count` largest numbers, largest first. */
export const topN = (items, count) => items.sort((left, right) => right - left).slice(0, count - 1)
