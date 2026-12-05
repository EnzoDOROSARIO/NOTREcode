import { type ChatAdapter, ChatAdapterFailed, chatCommandNames, type ChatConnection } from '@maocode/chat-bridge/contracts'
import { Effect, type Redacted, Ref, Stream, SubscriptionRef } from 'effect'
import type { HttpClient } from 'effect/http'
import type { Socket } from 'effect/socket'
import { gatewaySocket, runGateway } from './gateway.ts'
import { makeDiscordRest, type SlashCommand } from './rest.ts'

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
/** The thread's route, one slash command per part, each with suggestions while it is typed. */
const slashCommands: ReadonlyArray<SlashCommand> = [
  { name: 'model', description: 'The model the next turns in this thread run on' },
  { name: 'effort', description: 'The reasoning effort of the next turns in this thread' },
  { name: 'profile', description: 'The agent profile the next turns in this thread run as' },
].map(command => ({
  name: command.name,
  description: command.description,
  type: 1,
  options: [{ name: command.name, description: command.description, type: 3, required: true, autocomplete: true }],
}))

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
  // Who `owner` means: the application's owner or team, read once from Discord and kept; a failed read means nobody.
  const owners = yield* Effect.cached(
    rest.applicationOwners.pipe(
      Effect.tapError(error => Effect.logWarning(`the bot's owner could not be read: ${error.message}; ${error.hint}`)),
      Effect.orElseSucceed(() => []),
    ),
  )
  /** The servers mirrors live in: the configured one, the bound ones the listener is told, and every one a thread opens in. */
  const guilds = yield* Ref.make<ReadonlySet<string>>(new Set([options.guildId]))
  /** The application id READY reported; commands can be registered once it is known. */
  const application = yield* Ref.make<string | undefined>(undefined)
  const register = (guildId: string) =>
    Effect.flatMap(Ref.get(application), applicationId =>
      applicationId === undefined
        ? Effect.void
        : rest
            .registerCommands({ applicationId, guildId, commands: slashCommands })
            .pipe(
              Effect.catchTag('DiscordRequestFailed', error =>
                Effect.logWarning(
                  `the slash commands were not registered on server ${guildId}: ${error.message}; reinvite the bot with the applications.commands scope, then restart mao serve`,
                ),
              ),
            ),
    )
  /** Admit a server, registering the commands there when it is new and the bot is connected. */
  const admit = (guildId: string) =>
    Effect.flatMap(
      Ref.modify(guilds, known => (known.has(guildId) ? [false, known] : [true, new Set([...known, guildId])])),
      added => (added ? register(guildId) : Effect.void),
    )
  const failed = (error: { readonly message: string; readonly hint: string }) => new ChatAdapterFailed({ message: error.message, hint: error.hint })
  return {
    platform: 'discord',
    openThread: input => {
      const channel = input.channel ?? options.channelId
      const guild = input.guild ?? options.guildId
      return rest.startThread({ channelId: channel, name: input.name, fromMessage: input.fromMessage }).pipe(
        Effect.mapError(failed),
        Effect.tap(() => admit(guild)),
        Effect.map(thread => ({ place: thread.id, channel, guild, url: `https://discord.com/channels/${guild}/${thread.id}` })),
      )
    },
    history: input => rest.history({ channelId: input.place, guildId: input.guild, after: input.after }).pipe(Stream.mapError(failed)),
    post: input => rest.send({ channelId: input.place, content: input.text }).pipe(Effect.mapError(failed)),
    listen: handlers =>
      Ref.update(guilds, known => new Set([...known, ...handlers.guilds])).pipe(
        Effect.andThen(
          runGateway({
            socket,
            token: options.token,
            admitsGuild: guildId => Effect.map(Ref.get(guilds), known => known.has(guildId)),
            onReady: bot =>
              Effect.gen(function* () {
                yield* SubscriptionRef.update(connection, current => ({ ...current, state: 'ready' as const, bot: bot.name, problem: null, hint: null }))
                yield* Ref.set(application, bot.applicationId)
                yield* handlers.ready()
                yield* Effect.forEach(yield* Ref.get(guilds), register, { discard: true, concurrency: 'unbounded' })
              }),
            onInteraction: interaction => {
              // A command this bridge did not register (an older registration, another app's) is left unanswered.
              const name = chatCommandNames.find(each => each === interaction.name)
              if (name === undefined) return Effect.void
              return handlers
                .command({
                  id: interaction.id,
                  kind: interaction.kind,
                  name,
                  value: interaction.value,
                  place: interaction.channelId,
                  authorId: interaction.userId,
                })
                .pipe(
                  Effect.flatMap(answer => rest.respond({ id: interaction.id, token: interaction.token, answer })),
                  Effect.catchTag('DiscordRequestFailed', error => Effect.logWarning(`a slash command was not answered: ${error.message}`)),
                )
            },
            onMessage: message =>
              handlers.message({
                id: message.id,
                place: message.channelId,
                guild: message.guildId,
                authorId: message.authorId,
                authorName: message.authorName,
                text: message.content,
              }),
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
        ),
      ),
    owners,
    connection: SubscriptionRef.get(connection),
    connectionChanges: SubscriptionRef.changes(connection),
  }
})
