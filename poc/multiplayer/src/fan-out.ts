import type { Participant } from '@maocode/kernel'
import { Deferred, Effect, Stream } from 'effect'
import { connect } from './client.ts'
import { startInstallation } from './installation.ts'
import { messagesSend, messagesWatch } from './messages.ts'

export interface FanOutResult {
  readonly subscribers: number
  readonly messages: number
  readonly samples: number
  readonly p50: number
  readonly p99: number
  readonly max: number
}

const percentile = (sorted: ReadonlyArray<number>, fraction: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? Number.NaN

/**
 * Fan-out latency: one participant sends `messages.send` over its socket; every subscriber's `messages.watch` delta is timed from
 * just before the send frame leaves to the decoded delta on the subscriber's socket. Messages go one at a time, so the numbers are
 * per-message latency, not throughput under load. Clients run in the same process as the server (one event loop for both).
 */
export const measureFanOut = Effect.fn('fan-out measure')(function* (options: {
  readonly subscribers: number
  readonly messages: number
  readonly warmup: number
  /** Share of subscribers that are agents, whose view goes through the participant-matched redaction finalizer. */
  readonly agentShare: number
}) {
  const thread = 'bench'
  const participants = new Map<string, Participant>([['sender', { id: 'sender', kind: 'human' }]])
  const agents = Math.round(options.subscribers * options.agentShare)
  for (let index = 0; index < options.subscribers; index++) participants.set(`sub-${index}`, { id: `sub-${index}`, kind: index < agents ? 'agent' : 'human' })
  const installation = yield* startInstallation({ participants })

  const sentAt = new Map<string, number>()
  const latencies: Array<number> = []
  let remaining = 0
  let round = Deferred.makeUnsafe<void>()
  let measuring = false

  const ready = yield* Effect.forEach(
    Array.from({ length: options.subscribers }, (_, index) => index),
    index =>
      Effect.gen(function* () {
        const client = yield* connect({ url: installation.wsUrl, token: `sub-${index}` })
        const subscribed = yield* Deferred.make<void>()
        yield* client.subscribe(messagesWatch, { thread }).pipe(
          Stream.runForEach(event =>
            Effect.sync(() => {
              if (event._tag === 'Snapshot') return Deferred.doneUnsafe(subscribed, Effect.void)
              const start = sentAt.get(event.message.correlationId)
              if (measuring && start !== undefined) latencies.push(performance.now() - start)
              if (--remaining === 0) Deferred.doneUnsafe(round, Effect.void)
            }),
          ),
          Effect.forkScoped,
        )
        return subscribed
      }),
    { concurrency: 10 },
  )
  yield* Effect.forEach(ready, Deferred.await, { discard: true })

  const sender = yield* connect({ url: installation.wsUrl, token: 'sender' })
  const total = options.warmup + options.messages
  for (let index = 0; index < total; index++) {
    measuring = index >= options.warmup
    remaining = options.subscribers
    round = Deferred.makeUnsafe<void>()
    const correlationId = `m${index}`
    sentAt.set(correlationId, performance.now())
    yield* sender.invoke(messagesSend, { thread, text: `message ${index}` }, { correlationId })
    yield* Deferred.await(round)
  }

  const sorted = latencies.toSorted((left, right) => left - right)
  const result: FanOutResult = {
    subscribers: options.subscribers,
    messages: options.messages,
    samples: sorted.length,
    p50: percentile(sorted, 0.5),
    p99: percentile(sorted, 0.99),
    max: sorted.at(-1) ?? Number.NaN,
  }
  return result
})
