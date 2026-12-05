import { type ChatAdapter, ChatAdapterFailed, chatCommandNames, type ChatConnection } from '@maocode/chat-bridge/contracts'
import { Duration, Effect, Queue, type Redacted, Ref, Stream, SubscriptionRef } from 'effect'
import type { HttpClient } from 'effect/http'
import type { Socket } from 'effect/socket'
import { gatewaySocket, runGateway } from './gateway.ts'
import { type BridgeInstance, describeHolder, type GuardVerdict, type LockHolder, makeGuard } from './guard.ts'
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
  readonly baseUrl?: string | undefined
  /** The channel the single-listener lock lives in; defaults to `channelId`. */
  readonly lockChannelId?: string | undefined
  /** This maocode server, as the single-listener lock names it. */
  readonly instance: BridgeInstance
  /** The lock's lease and how often its holder renews it (and a standby server looks again). */
  readonly lease?: { readonly ttlMs: number; readonly renewMs: number }
}

/** A crashed holder frees the bot after 90 s; a holder renews every 30 s, so two missed renewals still hold. */
const defaultLease = { ttlMs: 90_000, renewMs: 30_000 }

const standbyHint = 'Stop that server, or run `mao chat-bridge takeover` on this one (a person runs it) to listen from here.'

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
  const lease = options.lease ?? defaultLease
  const guard = yield* makeGuard({ rest, channelId: options.lockChannelId ?? options.channelId, instance: options.instance, ttlMs: lease.ttlMs })
  /** A takeover wakes a server waiting in standby at once instead of at its next look. */
  const wake = yield* Queue.sliding<void>(1)
  const pause = Effect.raceFirst(Effect.sleep(Duration.millis(lease.renewMs)), Queue.take(wake))
  const standby = (holder: LockHolder) =>
    SubscriptionRef.update(connection, current => ({
      ...current,
      state: 'standby' as const,
      bot: null,
      problem: `another maocode server listens to this bot: ${describeHolder(holder)}`,
      hint: standbyHint,
    }))
  /** The holder's renewals while it listens; ends with the server that took the lease over. */
  const keepLease = (held: Ref.Ref<string>) =>
    Effect.gen(function* () {
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one renewal per period, in order
      while (true) {
        yield* Effect.sleep(Duration.millis(lease.renewMs))
        const verdict = yield* guard
          .renew(yield* Ref.get(held))
          .pipe(
            Effect.catchTag('DiscordRequestFailed', error => Effect.as(Effect.logWarning(`the chat-bridge lock was not renewed: ${error.message}`), undefined)),
          )
        if (verdict === undefined) continue
        if (verdict._tag === 'Standby') return verdict.holder
        yield* Ref.set(held, verdict.messageId)
      }
    })
  /**
   * Listen only while this server holds the lock: wait in standby while another live server holds it, stop listening
   * when a takeover moves it, and drop the lock on a clean stop so the next server need not wait out the lease.
   */
  const guarded = <E>(gateway: Effect.Effect<void, E>) =>
    Effect.gen(function* () {
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one lock decision at a time
      while (true) {
        const verdict: GuardVerdict | undefined = yield* guard.acquire(false).pipe(
          Effect.catchTag('DiscordRequestFailed', error =>
            Effect.as(
              SubscriptionRef.update(connection, current => ({
                ...current,
                state: 'connecting' as const,
                problem: `the chat-bridge lock in channel ${options.lockChannelId ?? options.channelId} could not be read: ${error.message}`,
                hint: `${error.hint} The bot also needs Read Message History there: it is how two servers on one bot agree which one listens.`,
              })),
              undefined,
            ),
          ),
        )
        if (verdict === undefined) {
          yield* pause
          continue
        }
        if (verdict._tag === 'Standby') {
          yield* standby(verdict.holder)
          yield* pause
          continue
        }
        yield* SubscriptionRef.update(connection, current => ({ ...current, state: 'connecting' as const, problem: null, hint: null }))
        const held = yield* Ref.make(verdict.messageId)
        const listening = gateway.pipe(
          Effect.catch(error => Effect.logWarning(`the Discord Gateway stopped: ${String(error)}`)),
          Effect.as(undefined),
        )
        const outcome = yield* Effect.raceFirst(listening, keepLease(held)).pipe(Effect.onInterrupt(() => Effect.flatMap(Ref.get(held), guard.release)))
        // The gateway ended for good (a refused token or intent): its state says why; the lock goes with it.
        if (outcome === undefined) return yield* Effect.flatMap(Ref.get(held), guard.release)
        yield* standby(outcome)
      }
    })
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
            guarded,
            Effect.forkScoped,
            Effect.asVoid,
          ),
        ),
      ),
    channels: rest.channels.pipe(Effect.mapError(failed)),
    admitGuild: admit,
    owners,
    takeover: guard.takeover.pipe(
      Effect.tap(() => Queue.offer(wake, undefined)),
      Effect.map(taken => ({ previous: taken.previous })),
      Effect.mapError(failed),
    ),
    connection: SubscriptionRef.get(connection),
    connectionChanges: SubscriptionRef.changes(connection),
  }
})
