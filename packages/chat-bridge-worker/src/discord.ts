import { DiscordMessagePayload, isHumanMessage } from '@maocode/chat-discord/message'
import { Effect, Redacted, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import type { BucketState, PolledMessage } from './schedule.ts'

export const discordApi = 'https://discord.com/api/v10'

/** Discord's largest history page. */
export const pageSize = 100

const decodePage = Schema.decodeUnknownEffect(Schema.Array(DiscordMessagePayload))
const RateLimited = Schema.Struct({ retry_after: Schema.Number, global: Schema.optionalKey(Schema.Boolean) })
const decodeRateLimited = Schema.decodeUnknownEffect(RateLimited)

/** One history read's outcome: a page, a rate limit to wait out, or a refusal the operator must repair. */
type PageResult =
  | { readonly _tag: 'Page'; readonly messages: ReadonlyArray<PolledMessage>; readonly bucket: BucketState }
  | { readonly _tag: 'Limited'; readonly retryAfterMs: number; readonly global: boolean }
  | { readonly _tag: 'Refused'; readonly status: number }

const header = (headers: Readonly<Record<string, string>>, name: string) => {
  const value = headers[name]
  if (value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * `GET /channels/{place}/messages`: after the cursor (100 at most), or the latest one when there is no cursor yet. A
 * 429 is never waited out here — the alarm reschedules instead, so the object is not billed for sleeping.
 */
export const readPage = Effect.fn('chat-bridge-worker history read')(function* (input: {
  readonly api: string
  readonly token: Redacted.Redacted<string>
  readonly place: string
  readonly after: string | null
}) {
  const client = yield* HttpClient.HttpClient
  const request = HttpClientRequest.get(`${input.api}/channels/${input.place}/messages`).pipe(
    HttpClientRequest.setUrlParams(input.after === null ? { limit: '1' } : { after: input.after, limit: String(pageSize) }),
    HttpClientRequest.setHeader('authorization', `Bot ${Redacted.value(input.token)}`),
  )
  const response = yield* client.execute(request)
  if (response.status === 429) {
    const limited = yield* response.json.pipe(
      Effect.flatMap(decodeRateLimited),
      Effect.orElseSucceed(() => ({ retry_after: 1, global: false })),
    )
    const global = limited.global === true || response.headers['x-ratelimit-global'] === 'true'
    return { _tag: 'Limited', retryAfterMs: Math.ceil(limited.retry_after * 1_000), global } satisfies PageResult
  }
  if (response.status >= 400) return { _tag: 'Refused', status: response.status } satisfies PageResult
  const page = yield* response.json.pipe(Effect.flatMap(decodePage))
  const resetAfter = header(response.headers, 'x-ratelimit-reset-after')
  return {
    _tag: 'Page',
    messages: page.map(message => ({
      id: message.id,
      human: isHumanMessage(message),
      authorId: message.author.id,
      authorName: message.author.global_name ?? message.author.username,
      text: message.content,
    })),
    bucket: { remaining: header(response.headers, 'x-ratelimit-remaining'), resetAfterMs: resetAfter === null ? null : Math.ceil(resetAfter * 1_000) },
  } satisfies PageResult
})

/**
 * Answers an interaction the object acknowledged: a slash command's private placeholder is edited, a button press gets
 * a private follow-up (editing `@original` would rewrite the message the button sits on).
 */
export const answerInteraction = Effect.fn('chat-bridge-worker interaction answer')(function* (input: {
  readonly api: string
  readonly applicationId: string
  readonly token: string
  readonly kind: 'command' | 'component'
  readonly text: string
}) {
  const client = yield* HttpClient.HttpClient
  const base = `${input.api}/webhooks/${input.applicationId}/${input.token}`
  const content = input.text.slice(0, 2_000)
  const request =
    input.kind === 'command'
      ? HttpClientRequest.patch(`${base}/messages/@original`).pipe(HttpClientRequest.bodyJsonUnsafe({ content }))
      : HttpClientRequest.post(base).pipe(HttpClientRequest.bodyJsonUnsafe({ content, flags: 64 }))
  const response = yield* client.execute(request)
  return response.status
})
