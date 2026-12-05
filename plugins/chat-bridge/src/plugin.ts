import { contribute, CurrentInvocation, definePlugin, type Invocation, KernelHandle, whenLoaded, withInvocation } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate } from '@maocode/storage'
import { type Message, messagesSend, threadsGet } from '@maocode/threads/contracts'
import { Cause, Clock, Effect, Queue, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type ChatAdapter,
  ChatBridgeRefused,
  ChatBridgeStorageFailed,
  type ChatBinding,
  chatBridgeBind,
  chatBridgeBindings,
  chatBridgeServe,
  type ChatInbound,
  chatInboundExtension,
  chatBridgeStatus,
  chatBridgeUnbind,
  operations,
} from './contracts.ts'
import { makeBridgeStore, migrations } from './store.ts'

export interface ChatBridgeOptions {
  /** The platform mirrors open on; `unconfiguredAdapter` when the installation named none. */
  readonly adapter: ChatAdapter
}

/** Who wrote what the bridge adds from chat: one bot participant, so nothing a chat user writes passes for a person here. */
const bridgeParticipant = { id: 'chat-bridge', kind: 'bot' } as const

const platformName = (platform: string) => `${platform.slice(0, 1).toUpperCase()}${platform.slice(1)}`

const textOf = (message: Message) =>
  message.parts
    .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
    .join('\n')
    .trim()

/** How a maocode author reads in chat: an agent by its agent id, anyone else by their participant id. */
const labelOf = (message: Message) => (message.author.kind === 'agent' ? `🤖 ${message.author.id.replace(/^agent:/u, '')}` : message.author.id)

/**
 * The chat bridge, first slice (plans/work/chat-bots.md): mirror one maocode thread into one thread of a configured chat
 * channel. Every text message posted in the maocode thread — the owner's, the agent's — is posted there; what people
 * write there is added to the maocode thread as a `chat-bridge` bot message with its author's chat name. A chat reply
 * never starts a turn and carries no rights: running the agent, approving and steering stay the owner's, in maocode.
 * Both directions are claimed per message, so a Gateway replay or a second observer relays once.
 */
export const chatBridgePlugin = (options: ChatBridgeOptions) =>
  definePlugin({
    id: 'chat-bridge',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      yield* migrate({ plugin: 'chat-bridge', migrations })
      const store = makeBridgeStore(yield* SqlClient.SqlClient)
      const handle = yield* KernelHandle
      const adapter = options.adapter
      const where = platformName(adapter.platform)

      /** Posts leave in the order maocode wrote them, one at a time, outside the `messages.send` that caused them. */
      const outbound = yield* Queue.unbounded<{ readonly binding: ChatBinding; readonly message: Message }>()
      const relayOut = (input: { readonly binding: ChatBinding; readonly message: Message }) =>
        Effect.gen(function* () {
          const text = textOf(input.message)
          if (text === '') return
          if (!(yield* store.claim(`out:${input.message.id}`, yield* Clock.currentTimeMillis))) return
          // A binding ended while the message waited: nothing more is posted.
          if ((yield* store.byThread(input.binding.thread)) === undefined) return
          yield* adapter.post({ place: input.binding.place, text: `**${labelOf(input.message)}**\n${text}` })
        }).pipe(Effect.catchCause(cause => Effect.logWarning(`a message was not mirrored to ${where}: ${Cause.pretty(cause)}`)))
      yield* Queue.take(outbound).pipe(Effect.flatMap(relayOut), Effect.forever, Effect.forkScoped)

      const mirrorOut = whenLoaded(
        contribute(messagesSend).observe({
          name: 'chat-mirror-out',
          tap: event => {
            if (event._tag !== 'Succeeded' || event.output.author.id === bridgeParticipant.id) return Effect.void
            const message = event.output
            return store.byThread(message.thread).pipe(
              Effect.flatMap(binding => (binding === undefined ? Effect.void : Queue.offer(outbound, { binding, message }))),
              Effect.catchCause(cause => Effect.logWarning(`a message was not queued for ${where}: ${Cause.pretty(cause)}`)),
              Effect.asVoid,
            )
          },
        }),
      )

      /** A person's chat message, added to the mirrored thread once; a place nobody bound is ignored. */
      const relayIn = (inbound: ChatInbound) =>
        Effect.gen(function* () {
          const text = inbound.text.trim()
          if (text === '') return
          const binding = yield* store.byPlace(inbound.place)
          if (binding === undefined) return
          if (!(yield* store.claim(`in:${adapter.platform}:${inbound.id}`, yield* Clock.currentTimeMillis))) return
          const kernel = yield* handle.ready
          const invocation: Invocation = { participant: bridgeParticipant, scope: { thread: binding.thread }, correlationId: `chat:${inbound.id}` }
          yield* kernel
            .invoke(messagesSend, {
              thread: binding.thread,
              parts: [
                { _tag: 'Text', text: `${inbound.authorName} (${where}): ${text}` },
                {
                  _tag: 'Extension',
                  kind: chatInboundExtension,
                  data: { platform: adapter.platform, place: inbound.place, messageId: inbound.id, authorId: inbound.authorId, authorName: inbound.authorName },
                },
              ],
            })
            .pipe(withInvocation(invocation))
        }).pipe(Effect.catchCause(cause => Effect.logWarning(`a ${where} message was not added to its thread: ${Cause.pretty(cause)}`)))

      const bind = contribute(chatBridgeBind).impl({
        name: 'chat-bridge',
        run: input =>
          Effect.gen(function* () {
            const existing = yield* store.byThread(input.thread)
            if (existing !== undefined) return { binding: existing, created: false }
            const kernel = yield* handle.ready
            const thread = yield* kernel.invoke(threadsGet, { thread: input.thread })
            const name = input.name ?? thread.title
            const opened = yield* adapter.openThread({ name })
            const binding: ChatBinding = {
              thread: thread.id,
              platform: adapter.platform,
              place: opened.place,
              url: opened.url,
              name,
              createdBy: (yield* CurrentInvocation).participant.id,
              createdAt: yield* Clock.currentTimeMillis,
            }
            yield* store.insert(binding)
            yield* adapter.post({
              place: binding.place,
              text: `Mirroring the maocode thread “${thread.title}”. Replies here are added to it; only its owner starts the agent.`,
            })
            return { binding, created: true }
          }).pipe(
            Effect.catchTag('ThreadNotFound', error =>
              Effect.fail(new ChatBridgeRefused({ message: `no thread ${error.thread} to mirror`, hint: 'Pick a thread id from `mao threads list`.' })),
            ),
            Effect.catchTag('ThreadsStorageFailure', error =>
              Effect.fail(
                new ChatBridgeStorageFailed({
                  message: `read the thread to mirror: ${error.message}`,
                  hint: 'Check the installation database with `mao doctor`, then retry.',
                }),
              ),
            ),
          ),
      })

      const bindings = contribute(chatBridgeBindings).impl({ name: 'chat-bridge', run: () => Effect.map(store.all, all => ({ bindings: all })) })

      const unbind = contribute(chatBridgeUnbind).impl({
        name: 'chat-bridge',
        run: input =>
          Effect.gen(function* () {
            const binding = yield* store.byThread(input.thread)
            if (binding === undefined || input.confirm !== true) return { binding: binding ?? null, removed: false }
            yield* store.remove(input.thread)
            yield* adapter
              .post({ place: binding.place, text: 'This thread is no longer mirrored from maocode; its history stays here.' })
              .pipe(Effect.catchTag('ChatAdapterFailed', error => Effect.logWarning(`the closing line was not posted: ${error.message}`)))
            return { binding, removed: true }
          }),
      })

      const status = contribute(chatBridgeStatus).impl({
        name: 'chat-bridge',
        run: () =>
          Effect.gen(function* () {
            return { connection: yield* adapter.connection, bindings: (yield* store.all).length }
          }),
      })

      const exposures = exposeTools({
        name: 'chat-bridge',
        entries: [
          {
            _tag: 'Tool',
            operation: chatBridgeStatus.id,
            render: {
              _tag: 'Text',
              lines: [
                '{connection.platform}: {connection.state}[[ as {connection.bot}]]',
                'mirrored threads: {bindings}',
                '[[{connection.problem}: ]]{connection.hint}',
              ],
            },
          },
          {
            _tag: 'Tool',
            operation: chatBridgeBindings.id,
            render: { _tag: 'Text', lines: [{ each: 'bindings', empty: 'no thread is mirrored', lines: ['{thread} → {name} · {url}'] }] },
          },
          {
            _tag: 'Tool',
            operation: chatBridgeBind.id,
            render: { _tag: 'Text', lines: ['{created|yes:mirroring}{created|no:already mirrored} {binding.thread} → {binding.name}', '{binding.url}'] },
          },
          {
            _tag: 'Tool',
            operation: chatBridgeUnbind.id,
            render: {
              _tag: 'Text',
              lines: ['{removed|yes:stopped mirroring}{removed|no:would stop mirroring (pass --confirm)} {binding.thread} → {binding.url}'],
            },
          },
        ],
      })

      const serve = contribute(chatBridgeServe).impl({
        name: 'chat-bridge',
        run: () =>
          Stream.unwrap(
            Effect.gen(function* () {
              yield* adapter.listen(relayIn)
              return Stream.concat(Stream.fromEffect(adapter.connection), Stream.never)
            }),
          ),
      })

      return [mirrorOut, bind, bindings, unbind, status, serve, whenLoaded(exposures)]
    }),
  })
