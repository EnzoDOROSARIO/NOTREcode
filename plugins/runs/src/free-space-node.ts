// oxlint-disable-next-line no-restricted-imports -- `statfs`, which Effect's `FileSystem` lacks.
import { statfs } from 'node:fs/promises'

// `#free-space` resolves here everywhere but in a Worker build (`workerd` condition of the package's `imports`), which
// takes `free-space-absent.ts` instead.

/** Free bytes on the file system that holds `folder`. */
export const freeBytes = async (folder: string): Promise<number> => {
  const info = await statfs(folder)

  return info.bavail * info.bsize
}
