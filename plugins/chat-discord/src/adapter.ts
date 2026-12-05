import { type ChatAdapter, ChatAdapterFailed, type ChatConnection } from '@maocode/chat-bridge/contracts'
import { Effect, type Redacted, type Stream, SubscriptionRef } from 'effect'
import type { HttpClient } from 'effect/http'
import type { Socket } from 'effect/socket'
import { gatewaySocket, runGateway } from './gateway.ts'
import { makeDiscordRest } from './rest.ts'

export interface DiscordAdapterOptions {
  readonly token: Redacted.Redacted<string>
  /** The server mirrors live in; messages from any other server are dropped. */
  readonly guildId: string
  /** The text channel each mirror opens its public thread in. */
  readonly channelId: string
  /** Defaults to the Discord Gateway over the host's WebSocket; a test hands in its own. */
  readonly socket?: Socket.Socket
  /** Defaults to Discord's REST root. */
  readonly baseUrl?: string
}

/**
 * Discord as a chat-bridge platform: a mirror is a public thread in the configured channel, a post is one message with
 * mentions off, and the listener is a resident Gateway connection that reconnects on drops and reports a refused token
 * or a withheld intent through `chatBridge.status` with the repair.
 */
export interface DiscordChatAdapter extends ChatAdapter {
  /** Every connection state from now on, starting with the current one. */
  readonly connectionChanges: Stream.Stream<ChatConnection>
}

export const discordAdapter = Effect.fn('discord adapter make')(function* (
  options: DiscordAdapterOptions,
): Effect.fn.Return<DiscordChatAdapter, never, HttpClient.HttpClient> {
  const socket = options.socket ?? (yield* gatewaySocket)
  const rest = yield* makeDiscordRest({ token: options.token, baseUrl: options.baseUrl })
  const connection = yield* SubscriptionRef.make<ChatConnection>({
    platform: 'discord',
    state: 'connecting',
    bot: null,
    guild: options.guildId,
    channel: options.channelId,
    problem: null,
    hint: null,
  })
  const failed = (error: { readonly message: string; readonly hint: string }) => new ChatAdapterFailed({ message: error.message, hint: error.hint })
  return {
    platform: 'discord',
    openThread: input =>
      rest.startThread({ channelId: options.channelId, name: input.name }).pipe(
        Effect.map(thread => ({ place: thread.id, url: `https://discord.com/channels/${options.guildId}/${thread.id}` })),
        Effect.mapError(failed),
      ),
    post: input => rest.send({ channelId: input.place, content: input.text }).pipe(Effect.mapError(failed)),
    listen: onMessage =>
      runGateway({
        socket,
        token: options.token,
        guildId: options.guildId,
        onReady: bot => SubscriptionRef.update(connection, current => ({ ...current, state: 'ready' as const, bot: bot.name, problem: null, hint: null })),
        onMessage: message =>
          onMessage({ id: message.id, place: message.channelId, authorId: message.authorId, authorName: message.authorName, text: message.content }),
      }).pipe(
        Effect.catchTag('DiscordGatewayRefused', error =>
          Effect.andThen(
            SubscriptionRef.update(connection, current => ({ ...current, state: 'refused' as const, problem: error.message, hint: error.hint })),
            Effect.logWarning(`the Discord bridge stopped: ${error.message}; ${error.hint}`),
          ),
        ),
        Effect.forkScoped,
        Effect.asVoid,
      ),
    connection: SubscriptionRef.get(connection),
    connectionChanges: SubscriptionRef.changes(connection),
  }
})
