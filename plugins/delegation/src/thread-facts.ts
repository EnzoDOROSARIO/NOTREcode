import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type ThreadFacts, threadsFacts } from '@notrecode/threads/facts'
import { Effect } from 'effect'
import { agentChildren, type TurnChild } from './contracts.ts'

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

/**
 * The thread list row's subagent facts (`threads.facts`): the children each thread delegated to, and for a thread that
 * mirrors a CLI subagent, that subagent's state. `subagentsOf` reads a parent's CLI subagents, one read per parent.
 */
const contribution = (input: { readonly subagentsOf: (parent: string) => Effect.Effect<ReadonlyArray<TurnChild>, unknown, Kernel> }) =>
  whenLoaded(
    contribute(threadsFacts).finalize({
      name: 'delegation-subagents',
      map: output =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          // Only a sub-thread with no turn on record can mirror a subagent: its parent's turns are read once each.
          const parents = [...new Set(output.facts.flatMap(facts => (facts.parent === null || facts.startedAt !== null ? [] : [facts.parent])))]
          const rows = yield* Effect.forEach(parents, parent => input.subagentsOf(parent).pipe(Effect.orElseSucceed(() => [])), { concurrency: 4 })
          const byThread = new Map(rows.flat().flatMap(row => (row.threadId === null ? [] : [[row.threadId, row] as const])))
          const facts = yield* Effect.forEach(
            output.facts,
            facts =>
              kernel.invoke(agentChildren, { threadId: facts.thread }).pipe(
                Effect.map(children => ({ ...facts, subagents: children.length })),
                Effect.orElseSucceed(() => facts),
                Effect.map(counted => mirrored(counted, byThread.get(facts.thread))),
              ),
            { concurrency: 8 },
          )

          return { facts }
        }),
    }),
  )

export class SubagentFacts {
  static readonly mirrored = mirrored
  static readonly contribution = contribution
}
