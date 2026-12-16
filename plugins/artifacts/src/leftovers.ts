import { contribute } from '@notrecode/kernel/contribution'
import { type InvokeError } from '@notrecode/kernel/errors'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { leftoverFailure, leftoversReap, leftoversScan } from '@notrecode/leftovers/contracts'
import type { Leftover, Outcome } from '@notrecode/leftovers/contracts'
import { Clock, Effect } from 'effect'
import type { Artifact, ArtifactStorageFailure } from './contracts.ts'
import { artifactsList, artifactsRemove } from './contracts.ts'

/** Rows one scan reads at most: beyond this the installation has other cleanup to run first (`artifacts.prune`). */
const maxRows = 1_000

type Criteria = { readonly olderThanDays: number; readonly project: string | null }

/** Every artifact one page chain yields, up to `maxRows`, following `cursor`/`next`. */
const readAll = Effect.fn('all read')(function* (
  cursor: string | null,
  seen: number,
): Effect.fn.Return<ReadonlyArray<Artifact>, InvokeError | ArtifactStorageFailure, Kernel> {
  const kernel = yield* Kernel
  const query: { readonly limit: number; readonly cursor?: string } = cursor === null ? { limit: 200 } : { limit: 200, cursor }
  return yield* kernel.invoke(artifactsList, query).pipe(
    Effect.flatMap(page => {
      const read = [...page.artifacts]
      if (page.next === null || seen + read.length >= maxRows) return Effect.succeed(read)
      return Effect.map(readAll(page.next, seen + read.length), rest => [...read, ...rest])
    }),
  )
})

/** What the scan reads beside `artifacts.list`: which artifacts a holder (`run:<id>`, `space:<pageId>`) keeps. */
interface ArtifactLeftoversDeps {
  readonly heldAmong: (ids: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>, ArtifactStorageFailure>
}

/**
 * The artifacts side of the leftovers seam: an artifact past the `expiresAt` its retention set, not pinned and not kept
 * by a holder, is a delete candidate (`artifacts.prune` would take it too). The age threshold is not applied: the
 * artifact's own expiry is already the grace period.
 */
const scanWith = (deps: ArtifactLeftoversDeps) => () =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const artifacts = yield* readAll(null, 0)
    const expired = artifacts.filter(artifact => !artifact.pinned && artifact.expiresAt !== null && artifact.expiresAt <= now)
    const held = yield* deps.heldAmong(expired.map(artifact => artifact.id))

    return expired
      .filter(artifact => !held.has(artifact.id))
      .map((artifact): Leftover => ({
        id: `artifact:${artifact.id}`,
        kind: 'artifact',
        title: artifact.name ?? artifact.id,
        detail: `expired at ${new Date(artifact.expiresAt ?? now).toISOString()}; removing deletes its bytes`,
        since: artifact.expiresAt,
        removable: true,
        blocker: null,
        owner: { thread: artifact.thread, by: artifact.createdBy, test: false, pid: null, since: artifact.createdAt },
        ownerGone: false,
        // An artifact is a blob, not a folder: its own size is the bytes removing it frees, already read above.
        sizeBytes: artifact.size,
      }))
  }).pipe(Effect.withSpan('leftovers scan artifacts'), Effect.mapError(leftoverFailure))

const reapWith = (scan: ReturnType<typeof scanWith>) => (input: { readonly ids: ReadonlyArray<string> } & Criteria) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const fresh = yield* scan()
    const byId = new Map(fresh.map(item => [item.id, item]))
    return yield* Effect.forEach(
      input.ids,
      (id): Effect.Effect<Outcome> => {
        const item = byId.get(id)
        if (item === undefined || !item.removable) return Effect.succeed({ id, removed: false, message: 'Not a current leftover: run leftovers.list again.' })
        return kernel.invoke(artifactsRemove, { id: id.slice('artifact:'.length), confirm: true }).pipe(
          Effect.map((): Outcome => ({ id, removed: true, message: 'Deleted.' })),
          Effect.catch((error): Effect.Effect<Outcome> =>
            Effect.succeed({ id, removed: false, message: `Deleting the artifact failed: ${leftoverFailure(error).message}` }),
          ),
        )
      },
      { concurrency: 2 },
    )
  }).pipe(Effect.withSpan('leftovers reap artifacts'), Effect.mapError(leftoverFailure))

/** Contributed by the artifacts plugin under kind `artifact`, only when the leftovers plugin is loaded too. */
export const artifactLeftovers = (deps: ArtifactLeftoversDeps) => {
  const scan = scanWith(deps)
  return [
    whenLoaded(contribute(leftoversScan).impl({ name: 'artifacts', match: { keys: ['artifact'] }, run: scan })),
    whenLoaded(contribute(leftoversReap).impl({ name: 'artifacts', match: { keys: ['artifact'] }, run: reapWith(scan) })),
  ]
}
