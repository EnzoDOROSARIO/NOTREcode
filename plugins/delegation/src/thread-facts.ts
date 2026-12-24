import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type PlacementFacts, type ThreadFacts, threadsFacts, threadsPlacementFacts } from '@notrecode/threads/facts'
import { Effect } from 'effect'
import { delegationChildCounts, type TurnChild } from './contracts.ts'

/**
 * A thread a CLI subagent is mirrored into has no turn of its own: its state, what it does and its timing are the
 * subagent's, as its parent's row reads them. A thread with a turn of its own (a reply started one) keeps that turn's.
 */
const mirrored = (facts: ThreadFacts, row: TurnChild | undefined): ThreadFacts => {
  if (row === undefined || row.source !== 'cli' || facts.startedAt !== null) return facts
  const endedAt = row.finishedAt ?? row.steps.at(-1)?.at ?? null
  if (row.state === 'running') return { ...facts, state: 'working', activity: row.current ?? 'Working', startedAt: row.startedAt, endedAt: null }
  return { ...facts, state: row.state === 'failed' ? 'failed' : facts.state, startedAt: row.startedAt, endedAt }
}

const startingWords = 'Its turn to start'

/**
 * A subagent its batch has not started yet waits for its turn: it has no run, so its thread read idle, and the list
 * counted it as finished (seen 2026-12-24, "2 finished" beside "2 waiting"). `starting` names those threads.
 */
const awaitingStart = <F extends Pick<ThreadFacts, 'thread' | 'state' | 'wake' | 'startedAt'>>(facts: F, starting: ReadonlySet<string>): F =>
  facts.state === 'idle' && facts.startedAt === null && starting.has(facts.thread)
    ? { ...facts, state: 'waiting', wake: { on: startingWords, at: null } }
    : facts

interface Source {
  /** A parent's CLI subagents. */
  readonly subagentsOf: (parent: string) => Effect.Effect<ReadonlyArray<TurnChild>, unknown, Kernel>
  /** The threads of batches still being started, as of each read. */
  readonly starting: ReadonlySet<string>
}

/**
 * The thread list row's subagent facts (`threads.facts`): the children each thread delegated to, read in one grouped
 * count for the whole page (`agent.children` per row would read every child's run and messages too), and for a thread
 * that mirrors a CLI subagent, that subagent's state. `subagentsOf` reads a parent's CLI subagents, one read per parent.
 */
const contribution = (input: Pick<Source, 'subagentsOf'>) =>
  whenLoaded(
    contribute(threadsFacts).finalize({
      name: 'delegation-subagents',
      map: output =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          if (output.facts.length === 0) return output
          const counts = yield* kernel.invoke(delegationChildCounts, { threads: output.facts.map(facts => facts.thread) }).pipe(
            Effect.map(found => new Map(found.counts.map(entry => [entry.thread, entry.count] as const))),
            Effect.orElseSucceed(() => new Map<string, number>()),
          )
          // Only a sub-thread with no turn on record can mirror a subagent: its parent's turns are read once each.
          const parents = [...new Set(output.facts.flatMap(facts => (facts.parent === null || facts.startedAt !== null ? [] : [facts.parent])))]
          const rows = yield* Effect.forEach(parents, parent => input.subagentsOf(parent).pipe(Effect.orElseSucceed(() => [])), { concurrency: 4 })
          const byThread = new Map(rows.flat().flatMap(row => (row.threadId === null ? [] : [[row.threadId, row] as const])))
          const facts = output.facts.map(facts =>
            mirrored({ ...facts, subagents: Math.max(facts.subagents, counts.get(facts.thread) ?? 0) }, byThread.get(facts.thread)),
          )

          return { facts }
        }),
    }),
  )

/**
 * The rows of subagents not started yet (`threads.facts`). It runs after the agent loop filled the state its runs give:
 * before it, every thread still reads idle, and one that works already would keep the words of a wait.
 */
const startingRows = (input: Pick<Source, 'starting'>) =>
  whenLoaded(
    contribute(threadsFacts).finalize({
      name: 'delegation-starting',
      band: 'resilience',
      map: output => Effect.succeed(input.starting.size === 0 ? output : { facts: output.facts.map(facts => awaitingStart(facts, input.starting)) }),
    }),
  )

/**
 * The same mirrored state for the counts (`threads.placementFacts`), so a working CLI subagent is counted where its row is
 * drawn. A CLI subagent works only while its parent does, so only the parents working or waiting now are read; a read of a
 * few named threads (`threads`) skips it, as those callers read the subagents themselves.
 */
const placements = (input: Source) =>
  whenLoaded(
    contribute(threadsPlacementFacts).finalize({
      name: 'delegation-subagents',
      band: 'resilience',
      map: (read, asked) =>
        Effect.gen(function* () {
          const output = input.starting.size === 0 ? read : { facts: read.facts.map(facts => awaitingStart(facts, input.starting)) }
          if (asked.threads !== undefined) return output
          const busy = new Set(output.facts.flatMap(facts => (facts.state === 'working' || facts.state === 'waiting' ? [facts.thread] : [])))
          const parents = new Set(
            output.facts.flatMap(facts => (facts.parent !== null && facts.startedAt === null && busy.has(facts.parent) ? [facts.parent] : [])),
          )
          if (parents.size === 0) return output
          const rows = yield* Effect.forEach(parents, parent => input.subagentsOf(parent).pipe(Effect.orElseSucceed(() => [])), { concurrency: 4 })
          const running = new Map(
            rows.flat().flatMap(row => (row.threadId !== null && row.source === 'cli' && row.state === 'running' ? [[row.threadId, row] as const] : [])),
          )

          return {
            facts: output.facts.map((facts): PlacementFacts => {
              const row = facts.startedAt === null ? running.get(facts.thread) : undefined
              return row === undefined ? facts : { ...facts, state: 'working', wake: null, startedAt: row.startedAt, endedAt: null }
            }),
          }
        }),
    }),
  )

export class SubagentFacts {
  static readonly mirrored = mirrored
  static readonly contribution = contribution
  static readonly startingRows = startingRows
  static readonly placements = placements
}
