/**
 * `#free-space` in a Worker build, where workerd has no file system to measure: the free space is unknown, and the
 * database vacuum reports that with its own next step instead of guessing a number.
 */
export const freeBytes = async (_folder: string): Promise<number> => {
  throw new Error('the free space is unknown in a Worker, which has no local disk')
}
