import { contribute, CurrentInvocation, definePlugin, type Participant } from '@maocode/kernel'
import { Clock, Effect, PubSub, Stream } from 'effect'
import { type Message, messagesSend, messagesWatch, type ParticipantRef, presenceGet, type WatchEvent } from './messages.ts'
import { type PresenceActor, readPresence } from './presence.ts'
import type { ThreadStore } from './thread-store.ts'

const toRef = (participant: Participant): ParticipantRef => ({ id: participant.id, kind: participant.kind })

/** Threads as a plugin: the default `messages.send` / `messages.watch` implementations over one ordered log per thread. */
export const threadsPlugin = (store: ThreadStore) =>
  definePlugin({
    id: 'threads',
    version: '0.0.0',
    operations: [messagesSend, messagesWatch],
    setup: Effect.succeed([
      contribute(messagesSend).impl({
        name: 'log',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            const onBehalfOf = invocation.participant.onBehalfOf
            return yield* store.append({
              thread: input.thread,
              text: input.text,
              author: toRef(invocation.participant),
              ...(onBehalfOf ? { onBehalfOf: toRef(onBehalfOf) } : {}),
              correlationId: invocation.correlationId,
              at: yield* Clock.currentTimeMillis,
            })
          }),
      }),
      contribute(messagesWatch).impl({
        name: 'log',
        strength: 'default',
        run: input =>
          Stream.unwrap(
            Effect.gen(function* () {
              const log = yield* store.log(input.thread)
              // Subscribe before reading the snapshot so no message falls between the two; duplicates are dropped by seq.
              const changes = yield* PubSub.subscribe(log.changes)
              const after = input.after ?? 0
              const cursor = log.messages.length
              const snapshot: WatchEvent = { _tag: 'Snapshot', thread: input.thread, messages: log.messages.slice(after), cursor }
              const deltas = Stream.fromSubscription(changes).pipe(
                Stream.filter(message => message.seq > cursor),
                Stream.map((message): WatchEvent => ({ _tag: 'Delta', message })),
              )
              return Stream.concat(Stream.succeed(snapshot), deltas)
            }),
          ),
      }),
    ]),
  })

const secretPattern = /sk-[A-Za-z0-9]+/g

const redactMessage = (message: Message): Message => ({ ...message, text: message.text.replace(secretPattern, '[redacted]') })

/**
 * Agents get a redacted view of every thread. One projection decorates both the snapshot and the deltas,
 * so a live view and a catch-up view can never disagree.
 */
export const redactionPlugin = definePlugin({
  id: 'redaction',
  version: '0.0.0',
  setup: Effect.succeed([
    contribute(messagesWatch).finalize({
      name: 'agents-see-redacted',
      band: 'policy',
      match: { participant: 'agent' },
      map: event =>
        Effect.succeed(
          event._tag === 'Snapshot' ? { ...event, messages: event.messages.map(redactMessage) } : { _tag: 'Delta', message: redactMessage(event.message) },
        ),
    }),
  ]),
})

export const presencePlugin = (actor: PresenceActor) =>
  definePlugin({
    id: 'presence',
    version: '0.0.0',
    operations: [presenceGet],
    setup: Effect.succeed([contribute(presenceGet).impl({ name: 'actor', strength: 'default', run: () => Effect.sync(() => readPresence(actor)) })]),
  })
