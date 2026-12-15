import type { Artifact } from './contracts.ts'
import { FsFailure } from '@notrecode/tools-core/contracts'
import { makeResolver } from '@notrecode/tools-core/workspace'
import { Effect, FileSystem, Path, type PlatformError } from 'effect'

/** The workspace-relative file an uploaded attachment takes: `<hash prefix>-<safe name>`, under the uploads folder. */
const uploadRelativePath = (artifactId: string, name: string | null): string => {
  const digest = artifactId.startsWith('sha256:') ? artifactId.slice('sha256:'.length) : artifactId
  const base = (name ?? '').split(/[\\/]/u).at(-1) ?? ''
  const cleaned = base
    .replace(/^\.+/u, '')
    .replace(/[^A-Za-z0-9._-]/gu, '_')
    .slice(0, 120)
  return `.notrecode/uploads/${digest.slice(0, 16)}-${cleaned === '' ? 'upload' : cleaned}`
}

const failure =
  (target: string) =>
  (error: PlatformError.PlatformError): FsFailure =>
    new FsFailure({
      path: target,
      message: error.message,
      hint: 'Check that the thread workspace is writable, then attach or open the file again.',
    })

/**
 * Writes a stored attachment into the calling thread's workspace so shell and file tools reach the same bytes the model
 * was given. Paths go through tools-core's resolver, so the file lands under the thread's workspace root (never the
 * server's cwd) and its folder carries its own `.gitignore`.
 */
export const makeUploads = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const resolve = yield* makeResolver

  const materialize = Effect.fn('upload materialize')(function* (input: {
    readonly artifact: Artifact
    readonly name: string | null
    readonly bytes: Uint8Array
  }) {
    const relative = uploadRelativePath(input.artifact.id, input.name)
    const target = yield* resolve(relative, 'write')
    const directory = path.dirname(target.absolute)
    yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.mapError(failure(target.relative)))
    const ignore = path.join(directory, '.gitignore')
    const hasIgnore = yield* fs.exists(ignore).pipe(Effect.mapError(failure(target.relative)))
    if (!hasIgnore) yield* fs.writeFileString(ignore, '*\n').pipe(Effect.mapError(failure(target.relative)))
    yield* fs.writeFile(target.absolute, input.bytes).pipe(Effect.mapError(failure(target.relative)))

    return { path: target.relative, bytes: input.bytes.length }
  })

  return { materialize }
})
