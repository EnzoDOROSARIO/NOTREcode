import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { leftoverFailure, leftoversReap, leftoversScan } from '@notrecode/leftovers/contracts'
import type { Leftover, Outcome } from '@notrecode/leftovers/contracts'
import { threadsGet } from '@notrecode/threads/contracts'
import { threadsFacts } from '@notrecode/threads/facts'
import { Array, Clock, Effect, Option } from 'effect'
import type { Workspace } from './contracts.ts'
import { workspacesList, workspacesRemove, workspacesStatus } from './contracts.ts'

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

/** The revisions above its base a workspace has not landed: what its `threads.archiveHolds` hold counts. */
const unlandedOf = (workspace: Workspace) =>
  Kernel.pipe(
    Effect.flatMap(kernel => kernel.invoke(workspacesStatus, { thread: workspace.thread })),
    Effect.map(status => status.revisions.filter(revision => !revision.empty).length),
    // A folder that is gone holds nothing to land; the `workspace` kind lists it once its thread is archived.
    Effect.catchTag('WorkspaceMissingDirectory', () => Effect.succeed(0)),
  )

/** The threads among `threads` the list draws under Done without a mark: the threads plugin's own `settled` fact. */
const settledOf = (threads: ReadonlyArray<string>) =>
  Kernel.pipe(
    Effect.flatMap(kernel => Effect.forEach(Array.chunksOf(threads, 100), chunk => kernel.invoke(threadsFacts, { threads: chunk }))),
    Effect.map(batches => new Set(batches.flatMap(batch => batch.facts.filter(fact => fact.settled).map(fact => fact.thread)))),
  )

/**
 * The threads auto-archive keeps because their workspace holds unlanded revisions: a live thread that settled (no write
 * for `threads.settleAfterHours`, never a pinned one) whose workspace still holds work above its base. The settle delay
 * is its grace, so `olderThanDays` does not apply. Never removable: land or abandon the work (the same `leftovers.land` /
 * `leftovers.abandon` a thread copy takes), and the sweep archives the thread on its own.
 */
const scanUnlanded = (criteria: Criteria) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const query: { readonly project?: string } = criteria.project === null ? {} : { project: criteria.project }
    const workspaces = yield* kernel.invoke(workspacesList, query)
    const settled = yield* settledOf(workspaces.map(workspace => workspace.thread))
    const found = yield* Effect.forEach(
      workspaces,
      workspace =>
        Effect.gen(function* () {
          if (!settled.has(workspace.thread)) return undefined
          const thread = yield* threadOf(workspace)
          if (Option.isNone(thread) || thread.value.archivedAt !== null) return undefined
          const commits = yield* unlandedOf(workspace)
          if (commits === 0) return undefined
          const revisions = commits === 1 ? '1 unlanded revision' : `${String(commits)} unlanded revisions`
          const blocker = `It holds ${revisions}, so auto-archive keeps the thread: land or abandon them, and it archives on its own.`

          return {
            id: `unlanded-thread:${workspace.thread}`,
            kind: 'unlanded-thread',
            title: thread.value.title,
            detail: `settled, no write since ${new Date(thread.value.updatedAt).toISOString()}; its workspace ${workspace.path} holds ${revisions}`,
            since: thread.value.updatedAt,
            removable: false,
            blocker,
            blockers: [
              { message: blocker, action: 'land' },
              { message: blocker, action: 'abandon' },
            ],
            owner: { thread: workspace.thread, by: null, test: false, pid: null, since: workspace.createdAt },
            ownerGone: false,
            project: workspace.project,
            path: workspace.path,
            commits,
          } satisfies Leftover
        }),
      { concurrency: 4 },
    )

    return found.filter((item): item is NonNullable<typeof item> => item !== undefined)
  }).pipe(Effect.withSpan('leftovers scan unlanded threads'), Effect.mapError(leftoverFailure))

/** Nothing of kind `unlanded-thread` is removed here: its work lands or is abandoned, then the thread archives itself. */
const reapUnlanded = (input: { readonly ids: ReadonlyArray<string> }) =>
  Effect.succeed(
    input.ids.map((id): Outcome => ({ id, removed: false, message: 'Its thread is still live: land or abandon its revisions, and auto-archive takes it.' })),
  )

/** Contributed by the workspace plugin under kinds `workspace` and `unlanded-thread`, only when leftovers is loaded too. */
export const workspaceLeftovers = [
  whenLoaded(contribute(leftoversScan).impl({ name: 'workspace', match: { keys: ['workspace'] }, run: scan })),
  whenLoaded(contribute(leftoversReap).impl({ name: 'workspace', match: { keys: ['workspace'] }, run: reap })),
  whenLoaded(contribute(leftoversScan).impl({ name: 'workspace-unlanded', match: { keys: ['unlanded-thread'] }, run: scanUnlanded })),
  whenLoaded(contribute(leftoversReap).impl({ name: 'workspace-unlanded', match: { keys: ['unlanded-thread'] }, run: reapUnlanded })),
]
