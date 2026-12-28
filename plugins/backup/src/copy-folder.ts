import { Effect, FileSystem, Option } from 'effect'

/** What a folder is, whatever its name leads to later. Not every file system numbers its folders: then its real path counts. */
export const identityOf = Effect.fn('backup folder identify')(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem
  const info = yield* fs.stat(folder)
  const number = Option.getOrElse(info.ino, () => 0n)

  return `${info.type} ${info.dev} ${number > 0n ? number : yield* fs.realPath(folder)}`
})

/**
 * Whether `folder` still is the one this file looked at. Its name could lead elsewhere since (a link in its place), and
 * there a file of the database's own name could be the live one. Unreadable counts as another folder.
 */
export const stillThere = (folder: string, identity: string) =>
  identityOf(folder).pipe(
    Effect.map(now => now === identity),
    Effect.orElseSucceed(() => false),
  )
