// oxlint-disable-next-line no-restricted-imports -- Effect's `FileSystem.Info` has no ctime and keeps mtime in milliseconds; only a bigint `lstat` gives the change stamp a content memo can trust.
import { lstat } from 'node:fs/promises'
import { Context, Effect, Layer, Option } from 'effect'

/**
 * What changes whenever a file's content may have changed: its identity, its size and both times in nanoseconds. A
 * writer can set mtime back (`touch -r`), but no user-space call sets ctime, so a write always moves the stamp.
 */
export interface FileChangeStamp {
  /** What the entry itself is: a link is never followed. */
  readonly kind: 'File' | 'Directory' | 'SymbolicLink' | 'Other'
  readonly dev: bigint
  readonly ino: bigint
  readonly size: bigint
  readonly mtimeNs: bigint
  readonly ctimeNs: bigint
}

export interface FileStampShape {
  /** The entry's own stamp, never following a link; none where the host cannot tell (a browser, a worker) or it is gone. */
  readonly stamp: (path: string) => Effect.Effect<Option.Option<FileChangeStamp>>
}

const kindOf = (info: { isFile: () => boolean; isDirectory: () => boolean; isSymbolicLink: () => boolean }): FileChangeStamp['kind'] => {
  if (info.isFile()) return 'File'
  if (info.isDirectory()) return 'Directory'
  if (info.isSymbolicLink()) return 'SymbolicLink'
  return 'Other'
}

const nodeFileStamp: FileStampShape = {
  stamp: path =>
    Effect.tryPromise(() => lstat(path, { bigint: true })).pipe(
      Effect.map(info =>
        Option.some({
          kind: kindOf(info),
          dev: info.dev,
          ino: info.ino,
          size: info.size,
          mtimeNs: info.mtimeNs,
          ctimeNs: info.ctimeNs,
        } satisfies FileChangeStamp),
      ),
      Effect.orElseSucceed(() => Option.none<FileChangeStamp>()),
    ),
}

const noFileStamp: FileStampShape = { stamp: () => Effect.succeedNone }

/** File change stamps. Defaults to the Node adapter like `Host`; a browser or worker entry provides `layerNone`. */
export const FileStamp = Context.Reference<FileStampShape>('@notrecode/host/FileStamp', { defaultValue: () => nodeFileStamp })

export const sameFileStamp = (left: FileChangeStamp, right: FileChangeStamp) =>
  left.kind === right.kind &&
  left.dev === right.dev &&
  left.ino === right.ino &&
  left.size === right.size &&
  left.mtimeNs === right.mtimeNs &&
  left.ctimeNs === right.ctimeNs

/**
 * True while a write in the same timestamp tick could leave the stamp as it is: a content memo taken this close to the
 * file's last change is never reused. A window of zero asks for no such protection, so a stamp slightly ahead of the wall
 * clock (Linux stamps files from a clock that can run a tick ahead) never disables the memo.
 */
export const isRacyStamp = (stamp: FileChangeStamp, nowNanos: bigint, windowNanos: bigint) => {
  const changed = stamp.mtimeNs > stamp.ctimeNs ? stamp.mtimeNs : stamp.ctimeNs
  return windowNanos > 0n && nowNanos - changed < windowNanos
}

export class FileStamps {
  /** No stamps: every caller re-reads what it would have memoized. */
  static readonly layerNone: Layer.Layer<never> = Layer.succeed(FileStamp, noFileStamp)
}
