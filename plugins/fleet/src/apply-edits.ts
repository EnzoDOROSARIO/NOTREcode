import { Effect, FileSystem, Path } from 'effect'
import { Digest } from 'effect/crypto'
import { FleetFailure } from './contracts.ts'
import type { ChangedFile, FileEntry } from './protocol.ts'

/** What an apply did: how many paths it wrote or deleted, and the paths it left alone because this side changed them. */
export interface AppliedEdits {
  readonly changed: number
  readonly conflicts: ReadonlyArray<string>
  readonly truncated: boolean
}

/** One path's outcome: written (1) or not (0), and the conflict it was left as when this side had changed it. */
interface Outcome {
  readonly written: number
  readonly conflict: string | undefined
}

const applyHint = 'Check that the workspace is writable, then run the turn again: the edits it makes stay on the worker otherwise.'

/**
 * Applies the files a run changed into the workspace the run was snapshotted from, with the snapshot's manifest as the
 * base of a three-way decision: a path whose content here is still the base takes the run's content (or its deletion),
 * a path that already holds the run's content is left as it is, and a path that changed here meanwhile is a conflict.
 * A conflict is reported, never merged and never overwritten: the bytes this side holds stay byte for byte.
 */
export const applyEdits = Effect.fn('fleet apply-edits')(function* (input: {
  /** The workspace root the run was snapshotted from; nothing outside it is written. */
  readonly root: string
  /** The snapshot's manifest: path → the hash this side's copy had when the run started. */
  readonly manifest: ReadonlyArray<FileEntry>
  /** The paths the run changed, with their content (`null` for a deletion). */
  readonly files: ReadonlyArray<ChangedFile>
  readonly truncated: boolean
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const base = new Map(input.manifest.map(entry => [entry.path, entry.hash]))
  const root = yield* fs.realPath(input.root).pipe(Effect.mapError(error => new FleetFailure({ message: `${input.root}: ${error.message}`, hint: applyHint })))

  /** The absolute target for a reported path, or undefined when it would land outside the root. */
  const inside = (relative: string) => {
    const joined = path.join(root, relative)
    const back = path.relative(root, joined)
    return back === '' || (!back.startsWith('..') && !path.isAbsolute(back)) ? joined : undefined
  }

  /** Whether a component of the path, the target included, is a symlink: writing through one could land outside the root. */
  const throughSymlink = (relative: string) =>
    Effect.gen(function* () {
      let current = root
      for (const part of path.relative(root, path.join(root, relative)).split(path.sep)) {
        current = path.join(current, part)
        const info = yield* fs.lstat(current).pipe(
          Effect.map(stat => stat.type),
          Effect.catchIf(
            error => error.reason._tag === 'NotFound',
            () => Effect.succeed(undefined),
          ),
          Effect.mapError(error => new FleetFailure({ message: `${relative}: ${error.message}`, hint: applyHint })),
        )
        if (info === undefined) return false
        if (info === 'SymbolicLink') return true
      }

      return false
    })

  const hashOf = (content: Uint8Array) => digest.digestHex(Digest.sha256, content)

  /** This side's copy: `undefined` when the path is not there (it may be one the run created). */
  const readLocal = (relative: string, target: string) =>
    fs.readFile(target).pipe(
      Effect.catchIf(
        error => error.reason._tag === 'NotFound',
        () => Effect.succeed(undefined),
      ),
      Effect.mapError(error => new FleetFailure({ message: `${relative}: ${error.message}`, hint: applyHint })),
    )

  const write = (relative: string, target: string, content: Uint8Array) =>
    fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(
      Effect.andThen(fs.writeFile(target, content)),
      Effect.mapError(error => new FleetFailure({ message: `${relative}: ${error.message}`, hint: applyHint })),
    )

  const outcome = yield* Effect.forEach(
    input.files,
    (file): Effect.Effect<Outcome, FleetFailure, FileSystem.FileSystem | Path.Path | Digest.Digest> =>
      Effect.gen(function* () {
        const kept: Outcome = { written: 0, conflict: undefined }
        const target = inside(file.path)
        // A path outside the root is a protocol violation, not a conflict: refuse the whole apply rather than write it.
        if (target === undefined || (yield* throughSymlink(file.path))) return yield* outsideWorkspace(file.path)
        const local = yield* readLocal(file.path, target)
        const baseHash = base.get(file.path)
        const localHash = local === undefined ? undefined : yield* hashOf(local)
        if (localHash !== baseHash) {
          // Changed here during the run: the same edit on both sides is not a conflict, a different one is left alone.
          const sameAsRemote = file.content === null ? local === undefined : local !== undefined && localHash === (yield* hashOf(file.content))
          return sameAsRemote ? kept : { written: 0, conflict: file.path }
        }
        // Untouched here: the run's content is the one to keep, a deletion included.
        if (file.content === null) {
          if (local === undefined) return kept
          yield* fs.remove(target).pipe(Effect.mapError(() => removedFailure(file.path)))
          return { written: 1, conflict: undefined }
        }
        if (local !== undefined && localHash === (yield* hashOf(file.content))) return kept
        yield* write(file.path, target, file.content)

        return { written: 1, conflict: undefined }
      }),
    { concurrency: 8 },
  )

  const applied: AppliedEdits = {
    changed: outcome.reduce((total, entry) => total + entry.written, 0),
    conflicts: outcome.flatMap(entry => (entry.conflict === undefined ? [] : [entry.conflict])).sort(),
    truncated: input.truncated,
  }
  yield* Effect.annotateCurrentSpan({ changed: applied.changed, conflicts: applied.conflicts.length })

  return applied
})

const outsideWorkspace = (path: string) =>
  Effect.fail(
    new FleetFailure({
      message: `${path} is outside the workspace the run was snapshotted from`,
      hint: 'Take a new snapshot of the workspace and retry the turn; a run never writes outside the workspace it started from.',
    }),
  )

const removedFailure = (path: string) => new FleetFailure({ message: `${path} could not be deleted as the run deleted it`, hint: applyHint })
