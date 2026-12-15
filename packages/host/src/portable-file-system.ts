import { Effect, type FileSystem, type PlatformError, Schedule } from 'effect'

/**
 * Windows refuses to rename onto, or to delete, a file another process holds open without `FILE_SHARE_DELETE`: an
 * antivirus scanning the file just written, the search indexer, a second writer renaming onto the same target. Node
 * answers `EPERM`, `EACCES` or `EBUSY` for a moment that passes, which macOS and Linux never do: their rename replaces the
 * name whatever is open. Every atomic write in notrecode (temporary file, then rename) would fail there at random, so the
 * decorated file system retries those two calls for a short while on Windows, as graceful-fs does for npm.
 */
const transient = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === 'PermissionDenied' || error.reason._tag === 'Busy' || (error.reason._tag === 'Unknown' && /ENOTEMPTY/u.test(error.message))

/** About two seconds in all: 10 ms, doubling up to 250 ms. A lock that outlasts it is not a moment, and the error stands. */
const retryPolicy = Schedule.min([Schedule.exponential('10 millis'), Schedule.spaced('250 millis')]).pipe(Schedule.upTo({ duration: '2 seconds' }))

const retried = <A>(effect: Effect.Effect<A, PlatformError.PlatformError>) => effect.pipe(Effect.retry({ schedule: retryPolicy, while: transient }))

/** `fs` itself off Windows; on Windows, the same service whose `rename` and `remove` wait out a transient lock. */
const portableFileSystem = (fs: FileSystem.FileSystem, platform: string): FileSystem.FileSystem =>
  platform !== 'win32'
    ? fs
    : {
        ...fs,
        rename: (oldPath, newPath) => retried(fs.rename(oldPath, newPath)),
        remove: (path, options) => retried(fs.remove(path, options)),
      }

/** The file system decoration the platform layers of notrecode's entry points apply (`PortablePlatform.layer`). */
export class PortableFileSystem {
  static readonly portable = portableFileSystem
  static readonly transient = transient
}
