import { contribute, CurrentInvocation, definePlugin, type Participant } from '@maocode/kernel'
import { Effect, PubSub, Stream } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { messagesList, messagesSend, messagesWatch, type ParticipantRef, ResourceMoved, threadsCreate, UnknownResource } from './contracts.ts'
import { LocalInstallation, ThreadEvents, ThreadStore } from './services.ts'
import type { ThreadState } from './store.ts'

const authorOf = (participant: Participant, installation: string): ParticipantRef => ({
  id: participant.id,
  kind: participant.kind,
  installation: participant.installation ?? installation,
})

const hosted = (resource: string, state: ThreadState | undefined): Effect.Effect<ThreadState, ResourceMoved | UnknownResource> => {
  if (state === undefined) return Effect.fail(new UnknownResource({ resource, reason: 'this installation does not host it; ask its owner for an invitation' }))
  if (state.movedTo !== undefined) return Effect.fail(new ResourceMoved({ resource, host: state.movedTo }))
  return Effect.succeed(state)
}

/** The authoritative writer for threads this installation hosts: sequence numbers are assigned here and nowhere else. */
export const threadsLocalPlugin = definePlugin({
  id: 'threads-local',
  version: '0.0.0',
  operations: [threadsCreate, messagesSend, messagesList, messagesWatch],
  setup: Effect.gen(function* () {
    const store = yield* ThreadStore
    const installation = (yield* LocalInstallation).identity
    const events = yield* ThreadEvents
    const random = yield* SecureRandom.SecureRandom
    return [
      contribute(threadsCreate).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const resource = `mao://${installation.multibase}/thread/${input.id ?? (yield* random.uuidV4())}`
            yield* store.createThread({ resource, title: input.title })
            return { resource }
          }),
      }),
      contribute(messagesSend).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            const result = yield* store.append({
              resource: input.resource,
              author: authorOf(invocation.participant, installation.did),
              text: input.text,
              correlationId: invocation.correlationId,
            })
            if (result._tag === 'Missing') return yield* new UnknownResource({ resource: input.resource, reason: 'this installation does not host it' })
            if (result._tag === 'Moved') return yield* new ResourceMoved({ resource: input.resource, host: result.host })
            yield* PubSub.publish(events, { _tag: 'Appended', message: result.message })
            return result.message
          }),
      }),
      contribute(messagesList).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            yield* hosted(input.resource, yield* store.thread(input.resource))
            return yield* store.listMessages({ resource: input.resource })
          }),
      }),
      contribute(messagesWatch).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Stream.unwrap(
            Effect.gen(function* () {
              // Subscribe before reading the backlog so nothing published in between is lost.
              const subscription = yield* PubSub.subscribe(events)
              yield* hosted(input.resource, yield* store.thread(input.resource))
              const backlog = yield* store.listMessages({ resource: input.resource, after: input.after ?? 0 })
              const lastBacklogSeq = backlog.at(-1)?.seq ?? input.after ?? 0
              const live = Stream.fromSubscription(subscription).pipe(
                Stream.mapEffect(event => {
                  if (event._tag === 'Moved') return event.error.resource === input.resource ? Effect.fail(event.error) : Effect.succeed(undefined)
                  return Effect.succeed(event.message.resource === input.resource && event.message.seq > lastBacklogSeq ? event.message : undefined)
                }),
                Stream.filter(message => message !== undefined),
              )
              return Stream.concat(Stream.fromIterable(backlog), live)
            }),
          ),
      }),
    ]
  }),
})
