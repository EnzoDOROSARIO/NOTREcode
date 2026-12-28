/**
 * Where the cache hit chart's axis starts: a few points under the lowest drawn hit, in steps of five, so small differences
 * read; never below zero. `null` values (buckets too small to say) are not drawn and do not count. Pure: the chart passes
 * the values it draws.
 */
export const cacheFloor = (values: ReadonlyArray<number | null>): number => {
  const measured = values.flatMap(value => (value === null ? [] : [value]))
  if (measured.length === 0) return 0
  return Math.max(0, Math.floor((Math.min(...measured) - 1) / 5) * 5)
}
