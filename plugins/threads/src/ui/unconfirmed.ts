import { Clock, Effect, Queue, Schedule, Stream } from 'effect'
import { agentReads } from '@notrecode/web-plugin/agent-reads'
import { KernelClient } from '@notrecode/web-plugin/client'

/**
 * What the page asks the server about a message nobody confirmed: whether it arrived, and to give it back. Loaded with
 * the first such message, so a page whose sends are answered carries none of it.
 */

export interface Asked {
  readonly threadId: string
  readonly id: string
}

/** A press younger than this may still be on its way from the page that made it, so "not there" is not yet an answer. */
const inFlightMillis = 10_000

const ask = (client: typeof KernelClient.Service, { threadId, id }: Asked) => agentReads.of().queue.find(client, { threadId, clientId: id })

/**
 * Whether the server has it: it says so, or the call fails. Equal reads in flight share one answer, and `look` asks too,
 * so a failure may belong to a question asked before the person pressed: one more is asked, which is this press's own.
 */
const find = (client: typeof KernelClient.Service, asked: Asked) => ask(client, asked).pipe(Effect.retry({ times: 1 }))

/** Takes out whatever its add left on the server: `gone`, or already `posted` in the thread. */
const withdraw = (client: typeof KernelClient.Service, asked: Asked) =>
  agentReads
    .of()
    .queue.remove(client, asked)
    .pipe(
      Effect.flatMap(({ removed }) => (removed === null ? find(client, asked) : Effect.succeed({ state: 'missing' }))),
      Effect.map(({ state }) => (state === 'missing' ? ('gone' as const) : state === 'posted' ? ('posted' as const) : ('unknown' as const))),
    )

/** Asks whether each one reached the server, again with growing waits until it says yes. */
const look = (threadId: string, entries: ReadonlyArray<{ readonly id: string; readonly at: number }>) =>
  Stream.callback<{ readonly id: string; readonly state: 'queued' | 'posted' | 'missing' | 'unknown' }, never, KernelClient>(queue =>
    Effect.forEach(
      entries,
      ({ id, at }) =>
        Effect.gen(function* () {
          const client = yield* KernelClient
          const state = yield* ask(client, { threadId, id }).pipe(
            Effect.timeout('5 seconds'),
            Effect.map(found => found.state),
            Effect.catch(() => Effect.succeed('unknown' as const)),
          )
          const early = state === 'missing' && (yield* Clock.currentTimeMillis) - at < inFlightMillis
          if (!early) yield* Queue.offer(queue, { id, state })

          return state === 'queued' || state === 'posted'
        }).pipe(Effect.repeat({ schedule: Schedule.min([Schedule.exponential('2 seconds'), Schedule.spaced('30 seconds')]), until: found => found })),
      { concurrency: 'unbounded', discard: true },
    ),
  )

export const Unconfirmed = { find, withdraw, look } as const
