import { Effect, Layer, Option, Schema } from 'effect'
import { Mac, SecureRandom } from 'effect/crypto'
import { type Json, Template } from './template.ts'

const webhookPresets = ['github', 'linear', 'generic'] as const

export const WebhookConfig = Schema.Struct({
  preset: Schema.Literals(webhookPresets).annotate({
    description:
      'github: X-Hub-Signature-256 over the body; linear: Linear-Signature over the body plus webhookTimestamp; generic: X-Notrecode-Signature over `<timestamp>.<body>` plus X-Notrecode-Timestamp.',
  }),
  secret: Schema.String.check(Schema.isPattern(/^secret:[\w.-]+$/)).annotate({
    description: 'The shared HMAC secret as a reference, `secret:ALIAS`; never the value.',
  }),
  events: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: 'Only these event names: GitHub `pull_request` or `pull_request.closed`, Linear `Issue.create`, generic X-Notrecode-Event.',
  }),
  toleranceSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600 }))).annotate({
    description: 'How old a signed timestamp may be (replay window). Default 300 (generic), 60 (linear).',
  }),
})
export type WebhookConfig = typeof WebhookConfig.Type

/** HMAC-SHA256 through WebCrypto, so the verifier runs on Node, Bun, workerd and the browser alike. */
export const macLayer = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

const encoder = new TextEncoder()

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const fromHex = (text: string): Uint8Array | undefined => {
  if (!/^(?:[\da-f]{2})+$/i.test(text)) return undefined
  return Uint8Array.from(text.match(/../g) ?? [], pair => Number.parseInt(pair, 16))
}

export const hmacHex = (secret: string, data: string) =>
  Effect.gen(function* () {
    const mac = yield* Mac.Mac
    const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(secret))

    return hex(yield* mac.sign(key, encoder.encode(data)))
  })

const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

export type Verdict =
  | { readonly _tag: 'Accepted'; readonly delivery: string | null; readonly names: ReadonlyArray<string>; readonly data: Json; readonly summary: string }
  | { readonly _tag: 'Rejected'; readonly status: number; readonly reason: string }

const reject = (status: number, reason: string): Verdict => ({ _tag: 'Rejected', status, reason })

/**
 * Verifies one delivery against the preset's signature scheme. Signatures compare in constant time; a stale signed
 * timestamp is a replay (`409`). Header names are matched lower-cased.
 */
export const verifyDelivery = (input: {
  readonly config: WebhookConfig
  readonly secret: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  readonly now: number
}) =>
  Effect.gen(function* () {
    const headers = Object.fromEntries(Object.entries(input.headers).map(([name, value]) => [name.toLowerCase(), value]))
    const parsed = Option.getOrElse(decodeBody(input.body), (): Json => ({ raw: input.body.slice(0, 4_000) }))
    const compare = (given: string | undefined, signed: string) =>
      Effect.map(hmacHex(input.secret, signed), expected => {
        const left = given === undefined ? undefined : fromHex(given)
        const right = fromHex(expected)
        return left !== undefined && right !== undefined && left.length === right.length && Mac.timingSafeEqual(left, right)
      })
    const fresh = (timestamp: number, toleranceSeconds: number) => Math.abs(input.now - timestamp) <= toleranceSeconds * 1000

    if (input.config.preset === 'github') {
      const signature = headers['x-hub-signature-256']?.replace(/^sha256=/, '')
      if (!(yield* compare(signature, input.body))) return reject(401, 'X-Hub-Signature-256 does not match the body signed with the trigger secret')
      const event = headers['x-github-event'] ?? 'unknown'
      const action = Template.fieldOf(parsed, 'action')
      const names = typeof action === 'string' ? [event, `${event}.${action}`] : [event]
      const repository = Template.fieldOf(Template.fieldOf(parsed, 'repository'), 'full_name')
      return {
        _tag: 'Accepted',
        delivery: headers['x-github-delivery'] ?? null,
        names,
        data: { event, action, payload: parsed },
        summary: `GitHub ${names.at(-1)}${typeof repository === 'string' ? ` on ${repository}` : ''}`,
      } satisfies Verdict
    }
    if (input.config.preset === 'linear') {
      if (!(yield* compare(headers['linear-signature'], input.body)))
        return reject(401, 'Linear-Signature does not match the body signed with the trigger secret')
      const timestamp = Template.fieldOf(parsed, 'webhookTimestamp')
      if (typeof timestamp !== 'number' || !fresh(timestamp, input.config.toleranceSeconds ?? 60))
        return reject(409, 'webhookTimestamp is missing or outside the replay window; Linear retries carry a fresh timestamp')
      const type = Template.fieldOf(parsed, 'type')
      const action = Template.fieldOf(parsed, 'action')
      const name = `${typeof type === 'string' ? type : (headers['linear-event'] ?? 'unknown')}${typeof action === 'string' ? `.${action}` : ''}`
      return {
        _tag: 'Accepted',
        delivery: headers['linear-delivery'] ?? null,
        names: [name, name.split('.')[0] ?? name],
        data: { event: name, payload: parsed },
        summary: `Linear ${name}`,
      } satisfies Verdict
    }
    const timestamp = Number(headers['x-notrecode-timestamp'])
    const signature = headers['x-notrecode-signature']?.replace(/^sha256=/, '')
    if (!Number.isFinite(timestamp)) return reject(400, 'X-Notrecode-Timestamp (epoch millis) is missing')
    if (!(yield* compare(signature, `${timestamp}.${input.body}`)))
      return reject(401, 'X-Notrecode-Signature does not match `<timestamp>.<body>` signed with the trigger secret')

    if (!fresh(timestamp, input.config.toleranceSeconds ?? 300))
      return reject(409, 'X-Notrecode-Timestamp is outside the replay window; sign the delivery again with the current time')
    const name = headers['x-notrecode-event'] ?? 'webhook'
    const summary = Template.fieldOf(parsed, 'summary')
    return {
      _tag: 'Accepted',
      delivery: headers['x-notrecode-delivery'] ?? null,
      names: [name],
      data: { event: name, payload: parsed },
      summary: typeof summary === 'string' ? summary : `webhook ${name}`,
    } satisfies Verdict
  })
