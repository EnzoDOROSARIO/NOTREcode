import { questionsList } from '@notrecode/agent-loop/questions'
import { integrationsList } from '@notrecode/integration-queue/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { runsList } from '@notrecode/runs/contracts'
import { exposeTools, type ToolExposure } from '@notrecode/runtime-contracts/exposure'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { vcsLog } from '@notrecode/workspace/contracts'
import { Clock, Effect } from 'effect'
import { type BranchSource, BranchMapUnavailable, branchMapRead } from './contracts.ts'
import { deriveBranches, type ThreadFacts, withinWindow } from './model.ts'
import { branchMapPanel } from './ui-metadata.ts'

export interface BranchMapOptions {
  /** Parked branches untouched for longer leave the map. Default 14 days. */
  readonly windowDays?: number
}

const defaultWindowDays = 14
/** The most revisions one read lists: a busy repository's whole fleet of agents, bounded. */
const revisionLimit = 1_000
const day = 86_400_000

/**
 * The branch map's one read. `vcs.log` draws the graph; `runs.list`, `questions.list` and `integrations.list` say which
 * thread works, waits on the person or lands. Each of those three is optional: a plugin that is off, failed, or a read
 * the caller's grant does not cover leaves its states unknown and is reported, and the map still draws.
 */
/** `notre branch-map`: one line per branch with its state and thread, then each source and whether it answered. */
const branchMapExposure: ToolExposure = {
  _tag: 'Tool',
  operation: branchMapRead.id,
  title: 'Branch map',
  readOnly: true,
  cli: { path: ['branch-map'] },
  render: {
    _tag: 'Text',
    lines: [
      '{trunk} · {root}',
      { each: 'branches', lines: ['{state|pad:10}{name}[[ · {thread.title}]]'], empty: 'no branch off {trunk} in the window' },
      { each: 'sources', lines: ['{source}: {state}[[ — {message}]]'] },
    ],
  },
}

export const branchMapPlugin = (options: BranchMapOptions = {}) =>
  definePlugin({
    id: 'branch-map',
    version: '0.1.0',
    operations: [branchMapRead],
    setup: Effect.sync(() => {
      const read = Effect.fn('branch-map read')(function* (input: typeof branchMapRead.input.Type) {
        const kernel = yield* Kernel
        const grant = yield* CallerGrant
        const now = yield* Clock.currentTimeMillis
        const windowDays = input.windowDays ?? options.windowDays ?? defaultWindowDays
        const sources: Array<BranchSource> = []
        const registered = new Set((yield* kernel.operations).map(operation => operation.id))
        const unavailable = (source: BranchSource['source'], message: string) =>
          Effect.sync(() => {
            sources.push({ source, state: 'unavailable', message })
            return undefined
          })
        /** One optional source: `undefined` when it is off, withheld or did not answer, with the reason beside the map. */
        const optional = <A, E, R>(source: BranchSource['source'], operation: string, effect: Effect.Effect<A, E, R>) => {
          if (!registered.has(operation)) return unavailable(source, `${operation} is off: turn on its plugin to see these states.`)
          if (grant !== undefined && !grant.has(operation)) return unavailable(source, `Your access does not include ${operation}; its states show as unknown.`)
          return effect.pipe(
            Effect.tap(() => Effect.sync(() => sources.push({ source, state: 'ok', message: null }))),
            Effect.catchCause(() => unavailable(source, `${operation} did not answer; its states show as unknown.`)),
          )
        }

        const log = yield* kernel
          .invoke(vcsLog, {
            ...(input.root === undefined ? {} : { root: input.root }),
            ...(input.thread === undefined ? {} : { thread: input.thread }),
            limit: revisionLimit,
          })
          .pipe(
            Effect.mapError(
              error =>
                new BranchMapUnavailable({
                  message: `The repository's revisions could not be read: ${'message' in error && typeof error.message === 'string' ? error.message : error._tag}`,
                  hint: 'Open the map from a thread whose project is a jj repository, or turn on the workspace plugin.',
                }),
            ),
          )
        if (log.vcs !== 'jj')
          return yield* new BranchMapUnavailable({
            message: `${log.root} is a ${log.vcs} repository; the branch map reads jj bookmarks and workspaces.`,
            hint: 'Open the map from a thread whose project is a jj repository, or use the VCS graph for git.',
          })
        sources.push({ source: 'vcs', state: 'ok', message: null })

        const [runs, questions, integrations] = yield* Effect.all(
          [
            optional('runs', 'runs.list', kernel.invoke(runsList, { states: ['queued', 'running', 'waitingApproval'], limit: 1000 })),
            optional('questions', 'questions.list', kernel.invoke(questionsList, { status: 'open', limit: 200 })),
            optional('integrations', 'integrations.list', kernel.invoke(integrationsList, { limit: 500 })),
          ],
          { concurrency: 'unbounded' },
        )
        const facts: ThreadFacts = {
          working: runs === undefined ? null : new Set(runs.flatMap(run => (run.threadId === null ? [] : [run.threadId]))),
          waiting:
            questions === undefined
              ? null
              : new Map(
                  questions.flatMap(question =>
                    [question.threadId, question.relayThreadId].flatMap(thread => (thread == null ? [] : [[thread, question.question] as const])),
                  ),
                ),
          landing:
            integrations === undefined
              ? null
              : new Map(
                  integrations.flatMap((entry): ReadonlyArray<readonly [string, { readonly status: 'queued' | 'landed'; readonly at: number }]> =>
                    entry.status === 'queued' || entry.status === 'running'
                      ? [[entry.thread, { status: 'queued', at: entry.enqueuedAt }]]
                      : entry.status === 'landed'
                        ? [[entry.thread, { status: 'landed', at: entry.settledAt ?? entry.enqueuedAt }]]
                        : [],
                  ),
                ),
        }
        const branches = withinWindow(deriveBranches({ revisions: log.revisions, facts }), now - windowDays * day)
        const trunk = log.landmarks.find(landmark => landmark.id === 'trunk')?.label ?? 'main'

        return { root: log.root, trunk, branches, sources, truncated: log.truncated, windowDays, readAt: now }
      })

      return [
        contributeUi({ plugin: 'branch-map', entries: [branchMapPanel] }),
        contribute(branchMapRead).impl({ name: 'jj', strength: 'default', run: read }),
        whenLoaded(exposeTools({ name: 'branch-map', entries: [branchMapExposure] })),
      ]
    }),
  })
