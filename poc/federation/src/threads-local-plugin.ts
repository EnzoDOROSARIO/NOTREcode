import { contribute, CurrentInvocation, definePlugin, type Participant } from '@maocode/kernel'
import { Effect, PubSub, Stream } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { type Message, messagesList, messagesSend, messagesWatch, type ParticipantRef, ResourceMoved, threadsCreate, UnknownResource } from './contracts.ts'
import type { KeyIdentity } from './identity.ts'
import type { Store, ThreadState } from './store.ts'

export type ThreadEvent = { readonly _tag: 'Appended'; readonly message: Message } | { readonly _tag: 'Moved'; readonly error: ResourceMoved }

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
export const threadsLocalPlugin = (deps: {
  readonly store: Store
  readonly installation: KeyIdentity
  readonly events: PubSub.PubSub<ThreadEvent>
  readonly random: SecureRandom.SecureRandom['Service']
}) =>
  definePlugin({
    id: 'threads-local',
    version: '0.0.0',
    operations: [threadsCreate, messagesSend, messagesList, messagesWatch],
    setup: Effect.sync(() => [
      contribute(threadsCreate).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const resource = `mao://${deps.installation.multibase}/thread/${input.id ?? (yield* deps.random.uuidV4())}`
            yield* deps.store.createThread({ resource, title: input.title })
            return { resource }
          }),
      }),
      contribute(messagesSend).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            const result = yield* deps.store.append({
              resource: input.resource,
              author: authorOf(invocation.participant, deps.installation.did),
              text: input.text,
              correlationId: invocation.correlationId,
            })
            if (result._tag === 'Missing') return yield* new UnknownResource({ resource: input.resource, reason: 'this installation does not host it' })
            if (result._tag === 'Moved') return yield* new ResourceMoved({ resource: input.resource, host: result.host })
            yield* PubSub.publish(deps.events, { _tag: 'Appended', message: result.message })
            return result.message
          }),
      }),
      contribute(messagesList).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            yield* hosted(input.resource, yield* deps.store.thread(input.resource))
            return yield* deps.store.listMessages({ resource: input.resource })
          }),
      }),
      contribute(messagesWatch).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Stream.unwrap(
            Effect.gen(function* () {
              // Subscribe before reading the backlog so nothing published in between is lost.
              const subscription = yield* PubSub.subscribe(deps.events)
              yield* hosted(input.resource, yield* deps.store.thread(input.resource))
              const backlog = yield* deps.store.listMessages({ resource: input.resource, after: input.after ?? 0 })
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
    ]),
  })
