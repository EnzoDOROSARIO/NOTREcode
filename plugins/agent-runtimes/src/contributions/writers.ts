import type { AgentWriter } from '@notrecode/agent-loop/only-reads'
import { agentWriters } from '@notrecode/agent-loop/only-reads'
import { contribute, type Contribution, type EachContribution } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type RunSummary, runsGet, runsList, runsRecord } from '@notrecode/runs/contracts'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { ExternalReceipt, intentStep } from '../external-receipt.ts'
import { KeeperClient } from '../keeper/client.ts'
import { runsFailure } from './run-common.ts'
import { BackgroundRuns, BackgroundWork } from './run-kinds.ts'
import type { ContributionDomain, RuntimeSources } from './sources.ts'

const decodeBackground = Schema.decodeUnknownOption(BackgroundWork)

/** The states a run holds its thread in once it was started; a queued one reads the lock when it starts. */
const startedStates = ['running', 'waitingApproval', 'waiting', 'paused'] as const

/** `runs.list` answers at most this many. */
const everyRun = 1000

/** Whether the CLI of a turn started able to change files: this process knows of its own drives, the journal of any. */
const startedFree = Effect.fnUntraced(function* (sources: RuntimeSources, runId: string) {
  const driven = sources.drives.get(runId)
  if (driven !== undefined) return driven
  const record = yield* (yield* Kernel).invoke(runsRecord, { runId })
  const intent = Option.flatMap(Option.fromNullishOr(record.entries.findLast(each => each.name === intentStep)), each => ExternalReceipt.readIntent(each.data))

  // No dispatch yet: its CLI has not started, and will under the lock as it is then.
  return Option.exists(intent, each => !each.onlyReads)
})

/** A parked turn counts only while its CLI is there; a settled one while its CLI has not ended yet. */
const runsCli = (sources: RuntimeSources, run: RunSummary) =>
  run.state === 'running' || run.state === 'waitingApproval' || sources.kills.has(run.runId) || sources.cliProcesses.has(run.runId)

const turnsOf = Effect.fnUntraced(function* (sources: RuntimeSources) {
  const kernel = yield* Kernel
  const active = yield* kernel.invoke(runsList, { kind: sources.kind, states: [...startedStates], limit: everyRun })
  const listed = new Set(active.map(run => run.runId))
  const ending = yield* Effect.forEach(
    [...sources.cliProcesses.keys()].filter(runId => !listed.has(runId)),
    runId => Effect.option(kernel.invoke(runsGet, { runId })),
  )
  const runs = [...active, ...ending.flatMap(run => (Option.isSome(run) ? [run.value] : []))].filter(run => runsCli(sources, run))
  const writing = yield* Effect.filter(runs, run => startedFree(sources, run.runId), { concurrency: 8 })

  return writing.flatMap((run): ReadonlyArray<AgentWriter> =>
    run.threadId === null
      ? []
      : [{ runId: run.runId, threadId: run.threadId, agent: sources.definition.id, kind: 'turn', startedAt: run.createdAt, label: null }],
  )
})

/** The commands a warm session left running, while its keeper runs a CLI that started without the lock. */
const backgroundOf = Effect.fnUntraced(function* (sources: RuntimeSources) {
  const home = sources.keeperHome
  if (home === null) return []
  const kernel = yield* Kernel
  const waiting = yield* kernel.invoke(runsList, { kind: sources.backgroundKind, states: [...startedStates], limit: everyRun })
  const rows = yield* Effect.forEach(
    waiting,
    run =>
      Effect.gen(function* () {
        const work = decodeBackground((yield* kernel.invoke(runsGet, { runId: run.runId })).input)
        if (Option.isNone(work)) return []
        // A keeper takes its record away once its CLI ended.
        const keeper = yield* KeeperClient.recorded({ home, runId: work.value.keeperId })
        if (Option.isNone(keeper) || keeper.value.onlyReads === true) return []
        const row: AgentWriter = {
          runId: run.runId,
          threadId: work.value.threadId,
          agent: sources.definition.id,
          kind: 'background',
          startedAt: run.createdAt,
          label: BackgroundRuns.label(work.value),
        }

        return [row]
      }),
    { concurrency: 8 },
  )

  return rows.flat()
})

/** The agents of this runtime that can still change files: a wrapped CLI keeps the rights it started with. */
const writers = (sources: RuntimeSources): ReadonlyArray<Contribution | EachContribution> => [
  whenLoaded(
    contribute(agentWriters).finalize({
      name: sources.definition.id,
      map: others =>
        Effect.all([turnsOf(sources), backgroundOf(sources)], { concurrency: 2 }).pipe(
          Effect.map(own => [...others, ...own.flat()]),
          Effect.provideService(FileSystem.FileSystem, sources.fileSystem),
          Effect.provideService(Path.Path, sources.path),
          Effect.mapError(runsFailure),
        ),
    }),
  ),
]

export const writersDomain: ContributionDomain = { file: 'writers.ts', order: 9, build: writers }
