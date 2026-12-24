// oxlint-disable-next-line no-restricted-imports -- one Effect per file costs several times the read itself, and Effect's `FileSystem` reads nothing synchronously. Only the walk's child process loads this module.
import { lstatSync, readdirSync } from 'node:fs'
import { Effect } from 'effect'
import type { FileReading, FolderReader } from './walk.ts'

const reasonOf = (cause: unknown): string => (cause instanceof Error && 'code' in cause ? String(cause.code) : String(cause))

/**
 * One folder in synchronous calls, which hold the thread until they answer: for a process that does nothing else
 * (`walk-main.ts`), never for the server.
 */
export const readFolderSync: FolderReader = dir =>
  Effect.sync(() => {
    const folders: Array<string> = []
    const files: Array<FileReading> = []
    const errors: Array<{ path: string; reason: string }> = []
    const prefix = dir.endsWith('/') ? dir : `${dir}/`
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) folders.push(entry.name)
        if (!entry.isFile()) continue
        const file = prefix + entry.name
        try {
          const info = lstatSync(file)
          files.push({
            bytes: info.blocks > 0 ? info.blocks * 512 : info.size,
            key: info.nlink > 1 ? `${info.dev}:${info.ino}` : null,
            links: info.nlink,
            // `info.mtime` rounds to the nearest millisecond here and down in the asynchronous call Effect makes.
            mtime: Math.floor(info.mtimeMs),
          })
        } catch (cause) {
          errors.push({ path: file, reason: `${reasonOf(cause)}: the file could not be read` })
        }
      }
    } catch (cause) {
      errors.push({ path: dir, reason: `${reasonOf(cause)}: the folder could not be read` })
    }

    return { folders, files, errors }
  })
