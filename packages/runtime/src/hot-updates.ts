import type { SourceRevision } from '@notrecode/host/source-revision'
import { Effect, Ref } from 'effect'

/** The checkout's files a running server is made of: sources, manifests and the lockfile. Documents and tests are not. */
const runs = (file: string) =>
  (/^(?:packages|plugins|apps)\/[^/]+\/(?:src\/|package\.json$)/u.test(file) || /^pnpm-(?:lock|workspace)\.yaml$/u.test(file)) &&
  !/\.(?:md|test\.tsx?)$/u.test(file)

/** What an update asks of a server that follows updates. */
type UpdateAnswer =
  /** This process runs what `commit` holds. */
  | { readonly kind: 'nothing'; readonly commit: string }
  /** Load these files (relative to the root) from `revision`. */
  | { readonly kind: 'load'; readonly revision: SourceRevision; readonly files: ReadonlyArray<string> }
  /** This update needs the restart that follows it. */
  | { readonly kind: 'restart-due'; readonly files: ReadonlyArray<string> }
  /** An earlier update still waits for its restart: these files may need code this process does not run. */
  | { readonly kind: 'restart-owed'; readonly files: ReadonlyArray<string> }

/**
 * What changed for a server that stays on the revision it booted (`notre serve --pinned`). It reads the answer from git, the
 * revision it serves against the one the checkout holds now, never from file events: those arrive late, in part, or for a
 * save nobody asked it to serve. Ask once per update, while the update holds the checkout still.
 */
export const makeUpdateFollower = Effect.fn('hot update follower make')(function* (options: {
  readonly booted: SourceRevision
  /** The revision the checkout holds now. */
  readonly read: () => SourceRevision
}) {
  const state = yield* Ref.make({ served: options.booted.commit, owed: false })

  return Effect.fn('hot update read')(function* (input: { readonly reload: boolean }) {
    const { served, owed } = yield* Ref.get(state)
    const { revision, files } = yield* Effect.try({
      try: () => {
        const now = options.read()

        return { revision: now, files: now.commit === served ? [] : now.changedSince(served).filter(runs) }
      },
      catch: error => (error instanceof Error ? error.message : String(error)),
      // Unknown is not unchanged: nothing is loaded in place until a new process starts on what is there.
    }).pipe(Effect.tapError(() => Ref.set(state, { served, owed: true })))
    if (files.length === 0) return { kind: 'nothing', commit: revision.commit } satisfies UpdateAnswer
    if (input.reload && !owed) {
      yield* Ref.set(state, { served: revision.commit, owed })

      return { kind: 'load', revision, files } satisfies UpdateAnswer
    }
    yield* Ref.set(state, { served, owed: true })

    return input.reload ? ({ kind: 'restart-owed', files } satisfies UpdateAnswer) : ({ kind: 'restart-due', files } satisfies UpdateAnswer)
  })
})
