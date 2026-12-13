import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { leftoverFailure, leftoversReap, leftoversScan } from '@notrecode/leftovers/contracts'
import type { Leftover, Outcome } from '@notrecode/leftovers/contracts'
import { threadsGet } from '@notrecode/threads/contracts'
import { Clock, Effect, Option } from 'effect'
import type { Workspace } from './contracts.ts'
import { workspacesList, workspacesRemove } from './contracts.ts'

const dayMillis = 86_400_000

type Criteria = { readonly olderThanDays: number; readonly project: string | null }

/**
 * One recorded workspace and the thread it belongs to: `Some` with the thread, or `None` when the thread record is gone
 * (purged). A missing threads plugin fails the scan instead of calling every workspace an orphan.
 */
const threadOf = (workspace: Workspace) =>
  Kernel.pipe(
    Effect.flatMap(kernel => kernel.invoke(threadsGet, { thread: workspace.thread })),
    Effect.map(Option.some),
    Effect.catchTag('ThreadNotFound', () => Effect.succeed(Option.none())),
  )

/**
 * The workspace side of the leftovers seam: a recorded thread workspace whose thread is archived past the grace period,
 * or whose thread record no longer exists. Removal goes through `workspaces.remove` without `force`, so a workspace that
 * still holds unintegrated changes is refused with that refusal as the outcome.
 */
const scan = (criteria: Criteria) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const cutoff = now - criteria.olderThanDays * dayMillis
    const kernel = yield* Kernel
    const query: { readonly project?: string } = criteria.project === null ? {} : { project: criteria.project }
    const workspaces = yield* kernel.invoke(workspacesList, query)
    const found = yield* Effect.forEach(
      workspaces,
      workspace =>
        Effect.map(threadOf(workspace), (thread): Leftover | undefined => {
          if (Option.isNone(thread))
            return {
              id: `workspace:${workspace.thread}`,
              kind: 'workspace',
              title: `thread workspace ${workspace.name}`,
              detail: `its thread ${workspace.thread} no longer exists; removing forgets the workspace and deletes ${workspace.path}`,
              since: null,
              removable: true,
              blocker: null,
              owner: { thread: workspace.thread, by: null, test: false, pid: null, since: workspace.createdAt },
              ownerGone: true,
              project: workspace.project,
              path: workspace.path,
            }
          const archivedAt = thread.value.archivedAt
          if (archivedAt === null || archivedAt > cutoff) return undefined
          return {
            id: `workspace:${workspace.thread}`,
            kind: 'workspace',
            title: `thread workspace ${workspace.name}`,
            detail: `its thread ${workspace.thread} was archived on ${new Date(archivedAt).toISOString()}; removing forgets the workspace and deletes ${workspace.path}`,
            since: archivedAt,
            removable: true,
            blocker: null,
            owner: { thread: workspace.thread, by: null, test: false, pid: null, since: workspace.createdAt },
            ownerGone: true,
            project: workspace.project,
            path: workspace.path,
          }
        }),
      { concurrency: 4 },
    )

    return found.filter((item): item is Leftover => item !== undefined)
  }).pipe(Effect.withSpan('leftovers scan workspaces'), Effect.mapError(leftoverFailure))

const reap = (input: { readonly ids: ReadonlyArray<string> } & Criteria) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const fresh = yield* scan(input)
    const byId = new Map(fresh.map(item => [item.id, item]))
    return yield* Effect.forEach(
      input.ids,
      (id): Effect.Effect<Outcome> => {
        const item = byId.get(id)
        if (item === undefined || !item.removable) return Effect.succeed({ id, removed: false, message: 'Not a current leftover: run leftovers.list again.' })
        return kernel.invoke(workspacesRemove, { thread: id.slice('workspace:'.length), confirm: true }).pipe(
          Effect.map((): Outcome => ({ id, removed: true, message: 'Workspace forgotten and its folder deleted.' })),
          Effect.catchTag('WorkspaceHasChanges', (error): Effect.Effect<Outcome> =>
            Effect.succeed({
              id,
              removed: false,
              message: `Unintegrated changes: ${error.changed.join('; ')}. Land or abandon them first.`,
            }),
          ),
          Effect.catch((error): Effect.Effect<Outcome> =>
            Effect.succeed({ id, removed: false, message: `Removing the workspace failed: ${leftoverFailure(error).message}` }),
          ),
        )
      },
      { concurrency: 2 },
    )
  }).pipe(Effect.withSpan('leftovers reap workspaces'), Effect.mapError(leftoverFailure))

/** Contributed by the workspace-jj plugin under kind `workspace`, only when the leftovers plugin is loaded too. */
export const workspaceLeftovers = [
  whenLoaded(contribute(leftoversScan).impl({ name: 'workspace-jj', match: { keys: ['workspace'] }, run: scan })),
  whenLoaded(contribute(leftoversReap).impl({ name: 'workspace-jj', match: { keys: ['workspace'] }, run: reap })),
]
