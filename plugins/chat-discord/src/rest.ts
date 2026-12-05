import { Duration, Effect, Option, Redacted, Schema, Stream } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { DiscordMessagePayload, isHumanMessage } from './message.ts'

/** Discord's REST root; a test points the client at its own loopback fixture instead. */
export const discordApi = 'https://discord.com/api/v10'

/** Discord's limit on ordinary message text: a longer one is cut with an ellipsis, never refused. */
export const maxContent = 2_000

/** Discord's limit on a thread name. */
const maxThreadName = 100

/** A public thread with no starter message: the channel-type Discord calls `PUBLIC_THREAD`. */
const publicThread = 11

/** A week, the longest auto-archive Discord allows without boosts: a quiet mirror stays open between sessions. */
const autoArchiveMinutes = 10_080

/** Interaction callback types: a message, and autocomplete choices. */
const channelMessage = 4
const autocompleteResult = 8

/** An interaction answer only its author sees. */
const ephemeral = 64

/** Discord shows at most 25 autocomplete choices. */
const maxChoices = 25

/** A chat-input slash command with one string option of its own name. */
export interface SlashCommand {
  readonly name: string
  readonly description: string
  readonly type: 1
  readonly options: ReadonlyArray<{
    readonly name: string
    readonly description: string
    readonly type: 3
    readonly required: true
    readonly autocomplete: true
  }>
}

/** What one interaction is answered with. */
export type InteractionAnswer = { readonly _tag: 'Reply'; readonly text: string } | { readonly _tag: 'Choices'; readonly choices: ReadonlyArray<string> }

/** How often one call waits out a 429 before giving up: Discord's buckets reset in seconds, not minutes. */
const maxRateLimitWaits = 5

/**
 * A Discord call failed. `message` says what Discord answered (status and its own code, never the token or the text sent)
 * and `hint` names the one repair: invite the bot, grant a permission, or store the token again.
 */
export class DiscordRequestFailed extends Schema.TaggedError<DiscordRequestFailed>()('DiscordRequestFailed', {
  message: Schema.String,
  hint: Schema.String,
  status: Schema.Int,
}) {}

const Created = Schema.Struct({ id: Schema.String })
const decodeCreated = Schema.decodeUnknownEffect(Created)
const decodeHistory = Schema.decodeUnknownEffect(Schema.Array(DiscordMessagePayload))
const historyPageSize = 100
const ChannelMessage = Schema.Struct({ id: Schema.String, author: Schema.Struct({ id: Schema.String }), content: Schema.String })
export type ChannelMessage = typeof ChannelMessage.Type
const decodeMessages = Schema.decodeUnknownEffect(Schema.Array(ChannelMessage))

const Application = Schema.Struct({
  owner: Schema.Struct({ id: Schema.String }),
  team: Schema.optionalKey(Schema.NullOr(Schema.Struct({ members: Schema.Array(Schema.Struct({ user: Schema.Struct({ id: Schema.String }) })) }))),
})
const decodeApplication = Schema.decodeUnknownEffect(Application)
const ErrorBody = Schema.Struct({ code: Schema.optionalKey(Schema.Int), message: Schema.optionalKey(Schema.String) })
const decodeErrorBody = Schema.decodeUnknownEffect(ErrorBody)
const RateLimited = Schema.Struct({ retry_after: Schema.Number })
const decodeRateLimited = Schema.decodeUnknownEffect(RateLimited)

const hintOf = (status: number) => {
  if (status === 401) return 'The bot token was refused: store it again with `mao secrets set DISCORD_BOT_TOKEN`.'
  if (status === 403 || status === 404)
    return 'Invite the bot to the server and give it View Channels, Send Messages, Create Public Threads and Send Messages in Threads on that channel.'
  return 'Retry in a moment; `mao chat-bridge status` shows whether the bot is connected.'
}

const clip = (text: string, limit: number) => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`)

export interface DiscordRestOptions {
  /** The bot token, resolved server-side from `secret:DISCORD_BOT_TOKEN`; it only ever leaves in the Authorization header. */
  readonly token: Redacted.Redacted<string>
  /** Defaults to {@link discordApi}. */
  readonly baseUrl?: string | undefined
}

/**
 * The Discord calls a mirror needs: open a public thread in a channel, post one message, rename a thread, register and
 * answer its slash commands. Every
 * post disables mentions (`allowed_mentions.parse = []`), so a mirrored line never pings `@everyone` or a person; a 429
 * waits Discord's own `retry_after` and retries, bounded.
 */
export const makeDiscordRest = Effect.fn('discord rest make')(function* (options: DiscordRestOptions) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(HttpClientRequest.prependUrl(options.baseUrl ?? discordApi)),
    HttpClient.mapRequest(HttpClientRequest.setHeader('authorization', `Bot ${Redacted.value(options.token)}`)),
  )

  const call = (request: HttpClientRequest.HttpClientRequest, what: string) =>
    Effect.gen(function* () {
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one retry after each 429 wait, in order
      for (let attempt = 0; ; attempt++) {
        const response = yield* client
          .execute(request)
          .pipe(
            Effect.mapError(
              error => new DiscordRequestFailed({ message: `${what}: Discord could not be reached (${error._tag})`, hint: hintOf(0), status: 0 }),
            ),
          )
        if (response.status === 429 && attempt < maxRateLimitWaits) {
          const limited = yield* response.json.pipe(
            Effect.flatMap(decodeRateLimited),
            Effect.orElseSucceed(() => ({ retry_after: 1 })),
          )
          yield* Effect.sleep(Duration.millis(Math.ceil(limited.retry_after * 1_000)))
          continue
        }
        if (response.status >= 200 && response.status < 300) return yield* response.json.pipe(Effect.orElseSucceed(() => ({})))
        const body = yield* response.json.pipe(
          Effect.flatMap(decodeErrorBody),
          Effect.orElseSucceed((): typeof ErrorBody.Type => ({})),
        )
        return yield* new DiscordRequestFailed({
          message: `${what}: Discord answered ${response.status}${body.code === undefined ? '' : ` (code ${body.code}${body.message === undefined ? '' : `, ${body.message}`})`}`,
          hint: hintOf(response.status),
          status: response.status,
        })
      }
    })

  const missingId = (what: string) => new DiscordRequestFailed({ message: `${what}: Discord answered without an id`, hint: hintOf(0), status: 0 })

  return {
    history: (input: { readonly channelId: string; readonly guildId: string; readonly after: string }) =>
      Stream.paginate(input.after, after =>
        Effect.gen(function* () {
          const body = yield* call(
            HttpClientRequest.get(`/channels/${input.channelId}/messages`).pipe(HttpClientRequest.setUrlParams({ after, limit: String(historyPageSize) })),
            'read Discord history',
          ).pipe(
            Effect.mapError(error =>
              error.status === 403
                ? new DiscordRequestFailed({
                    status: error.status,
                    message: error.message,
                    hint: 'Give the bot Read Message History on the mirror’s channel, then reconnect.',
                  })
                : error,
            ),
          )
          const page = yield* decodeHistory(body).pipe(
            Effect.mapError(
              () =>
                new DiscordRequestFailed({
                  status: 0,
                  message: 'Discord returned invalid message history',
                  hint: 'Check `mao chat-bridge status`, then reconnect to retry.',
                }),
            ),
          )
          // Discord returns each `after` page newest first. Even a bot-only page must advance the scan.
          const next = page.length === historyPageSize ? page[0]?.id : undefined
          const messages = page
            .toReversed()
            .filter(message => message.channel_id === input.channelId && isHumanMessage(message))
            .map(message => ({
              id: message.id,
              place: message.channel_id,
              guild: input.guildId,
              authorId: message.author.id,
              authorName: message.author.global_name ?? message.author.username,
              text: message.content,
            }))
          return [messages, next === after ? Option.none() : Option.fromUndefinedOr(next)] as const
        }),
      ),
    /** A public thread in `channelId`, named after the maocode thread: the Discord side of one mirror. */
    startThread: (input: { readonly channelId: string; readonly name: string; readonly fromMessage?: string | undefined }) =>
      call(
        HttpClientRequest.post(
          input.fromMessage === undefined ? `/channels/${input.channelId}/threads` : `/channels/${input.channelId}/messages/${input.fromMessage}/threads`,
        ).pipe(
          HttpClientRequest.bodyJsonUnsafe(
            input.fromMessage === undefined
              ? { name: clip(input.name, maxThreadName), type: publicThread, auto_archive_duration: autoArchiveMinutes }
              : { name: clip(input.name, maxThreadName), auto_archive_duration: autoArchiveMinutes },
          ),
        ),
        'open a Discord thread',
      ).pipe(Effect.flatMap(value => decodeCreated(value).pipe(Effect.mapError(() => missingId('open a Discord thread'))))),
    /** One message, mentions disabled, cut to Discord's 2,000 characters. */
    send: (input: { readonly channelId: string; readonly content: string }) =>
      call(
        HttpClientRequest.post(`/channels/${input.channelId}/messages`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ content: clip(input.content, maxContent), allowed_mentions: { parse: [] } }),
        ),
        'post to Discord',
      ).pipe(Effect.flatMap(value => decodeCreated(value).pipe(Effect.mapError(() => missingId('post to Discord'))))),
    /** The Discord accounts that own this bot: its application's owner, or every member of the team that owns it. */
    applicationOwners: call(HttpClientRequest.get('/oauth2/applications/@me'), 'read the bot owner').pipe(
      Effect.flatMap(value => decodeApplication(value).pipe(Effect.mapError(() => missingId('read the bot owner')))),
      Effect.map(application =>
        application.team === null || application.team === undefined ? [application.owner.id] : application.team.members.map(member => member.user.id),
      ),
    ),
    /** Replace this application's slash commands on one server: guild commands show at once, global ones take an hour. */
    registerCommands: (input: { readonly applicationId: string; readonly guildId: string; readonly commands: ReadonlyArray<SlashCommand> }) =>
      call(
        HttpClientRequest.put(`/applications/${input.applicationId}/guilds/${input.guildId}/commands`).pipe(HttpClientRequest.bodyJsonUnsafe(input.commands)),
        'register the slash commands',
      ).pipe(Effect.asVoid),
    /** Answer one interaction: a private line to whoever sent the command, or the choices while they type. */
    respond: (input: { readonly id: string; readonly token: string; readonly answer: InteractionAnswer }) =>
      call(
        HttpClientRequest.post(`/interactions/${input.id}/${input.token}/callback`).pipe(
          HttpClientRequest.bodyJsonUnsafe(
            input.answer._tag === 'Reply'
              ? { type: channelMessage, data: { content: clip(input.answer.text, maxContent), flags: ephemeral, allowed_mentions: { parse: [] } } }
              : {
                  type: autocompleteResult,
                  data: { choices: input.answer.choices.slice(0, maxChoices).map(choice => ({ name: clip(choice, 100), value: clip(choice, 100) })) },
                },
          ),
        ),
        'answer the slash command',
      ).pipe(Effect.asVoid),
    /** The bot's own user id. */
    me: call(HttpClientRequest.get('/users/@me'), 'read the bot user').pipe(
      Effect.flatMap(value => decodeCreated(value).pipe(Effect.mapError(() => missingId('read the bot user')))),
      Effect.map(user => user.id),
    ),
    /** The newest messages of a channel, newest first (needs Read Message History). */
    recentMessages: (channelId: string) =>
      call(
        HttpClientRequest.get(`/channels/${channelId}/messages`).pipe(HttpClientRequest.setUrlParam('limit', String(historyPageSize))),
        'read a Discord channel',
      ).pipe(Effect.flatMap(value => decodeMessages(value).pipe(Effect.mapError(() => missingId('read a Discord channel'))))),
    /** Replace the text of one of the bot's own messages. */
    edit: (input: { readonly channelId: string; readonly messageId: string; readonly content: string }) =>
      call(
        HttpClientRequest.patch(`/channels/${input.channelId}/messages/${input.messageId}`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ content: clip(input.content, maxContent), allowed_mentions: { parse: [] } }),
        ),
        'edit a Discord message',
      ).pipe(Effect.asVoid),
    /** Delete one of the bot's own messages. */
    remove: (input: { readonly channelId: string; readonly messageId: string }) =>
      call(HttpClientRequest.delete(`/channels/${input.channelId}/messages/${input.messageId}`), 'delete a Discord message').pipe(Effect.asVoid),
    /** A thread's new name, after the maocode thread was renamed or the mirror is closed. */
    rename: (input: { readonly channelId: string; readonly name: string }) =>
      call(
        HttpClientRequest.patch(`/channels/${input.channelId}`).pipe(HttpClientRequest.bodyJsonUnsafe({ name: clip(input.name, maxThreadName) })),
        'rename a Discord thread',
      ).pipe(Effect.asVoid),
  }
})

export type DiscordRest = Effect.Success<ReturnType<typeof makeDiscordRest>>
