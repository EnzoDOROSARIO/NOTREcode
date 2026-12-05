import { Duration, Effect, Redacted, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'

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
const ErrorBody = Schema.Struct({ code: Schema.optionalKey(Schema.Int), message: Schema.optionalKey(Schema.String) })
const decodeErrorBody = Schema.decodeUnknownEffect(ErrorBody)
const RateLimited = Schema.Struct({ retry_after: Schema.Number })
const decodeRateLimited = Schema.decodeUnknownEffect(RateLimited)

const hintOf = (status: number) => {
  if (status === 401) return 'The bot token was refused: store it again with `mao secrets set DISCORD_BOT_TOKEN`.'
  if (status === 403 || status === 404)
    return 'Invite the bot to the server and give it View Channels, Send Messages, Create Public Threads and Send Messages in Threads on that channel.'
  return 'Retry in a moment; `mao chat status` shows whether the bot is connected.'
}

const clip = (text: string, limit: number) => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`)

export interface DiscordRestOptions {
  /** The bot token, resolved server-side from `secret:DISCORD_BOT_TOKEN`; it only ever leaves in the Authorization header. */
  readonly token: Redacted.Redacted<string>
  /** Defaults to {@link discordApi}. */
  readonly baseUrl?: string
}

/**
 * The three Discord calls a mirror needs: open a public thread in a channel, post one message, rename a thread. Every
 * post disables mentions (`allowed_mentions.parse = []`), so a mirrored line never pings `@everyone` or a person; a 429
 * waits Discord's own `retry_after` and retries, bounded.
 */
export const makeDiscordRest = (options: DiscordRestOptions) =>
  Effect.gen(function* () {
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
            Effect.orElseSucceed(() => ({})),
          )
          return yield* new DiscordRequestFailed({
            message: `${what}: Discord answered ${response.status}${body.code === undefined ? '' : ` (code ${body.code}${body.message === undefined ? '' : `, ${body.message}`})`}`,
            hint: hintOf(response.status),
            status: response.status,
          })
        }
      })

    const created = (value: unknown, what: string) =>
      decodeCreated(value).pipe(
        Effect.mapError(() => new DiscordRequestFailed({ message: `${what}: Discord answered without an id`, hint: hintOf(0), status: 0 })),
      )

    return {
      /** A public thread in `channelId`, named after the maocode thread: the Discord side of one mirror. */
      startThread: (input: { readonly channelId: string; readonly name: string }) =>
        call(
          HttpClientRequest.post(`/channels/${input.channelId}/threads`).pipe(
            HttpClientRequest.bodyJsonUnsafe({ name: clip(input.name, maxThreadName), type: publicThread, auto_archive_duration: autoArchiveMinutes }),
          ),
          'open a Discord thread',
        ).pipe(Effect.flatMap(value => created(value, 'open a Discord thread'))),
      /** One message, mentions disabled, cut to Discord's 2,000 characters. */
      send: (input: { readonly channelId: string; readonly content: string }) =>
        call(
          HttpClientRequest.post(`/channels/${input.channelId}/messages`).pipe(
            HttpClientRequest.bodyJsonUnsafe({ content: clip(input.content, maxContent), allowed_mentions: { parse: [] } }),
          ),
          'post to Discord',
        ).pipe(Effect.flatMap(value => created(value, 'post to Discord'))),
      /** A thread's new name, after the maocode thread was renamed or the mirror is closed. */
      rename: (input: { readonly channelId: string; readonly name: string }) =>
        call(
          HttpClientRequest.patch(`/channels/${input.channelId}`).pipe(HttpClientRequest.bodyJsonUnsafe({ name: clip(input.name, maxThreadName) })),
          'rename a Discord thread',
        ).pipe(Effect.asVoid),
    }
  })

export type DiscordRest = Effect.Success<ReturnType<typeof makeDiscordRest>>
