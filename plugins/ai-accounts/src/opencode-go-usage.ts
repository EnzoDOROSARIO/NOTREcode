import { Effect, Redacted, Schema, type Duration } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import type { Account, ExtraUsage, QuotaWindow } from './contracts.ts'
import { boundedText } from './version-registry.ts'

const Meter = Schema.Struct({
  status: Schema.Literals(['ok', 'rate-limited']),
  percent: Schema.Finite,
  resetsAt: Schema.String,
})
const Usage = Schema.fromJsonString(Schema.Struct({ usage: Schema.Struct({ rolling: Meter, weekly: Meter, monthly: Meter }) }))
const ErrorReply = Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }))
const decodeErrorReply = Schema.decodeUnknownOption(ErrorReply)

export const isOpencodeGoApi = (account: Account) => account.kind === 'api' && account.provider === 'opencode-go'

export const unreadOpencodeGo = (why: string) => `OpenCode Go usage is unavailable: ${why}.`

const windowOf = (id: string, label: string, kind: QuotaWindow['kind'], windowMinutes: number | null, meter: typeof Meter.Type): QuotaWindow => {
  const reset = Date.parse(meter.resetsAt)
  return {
    id,
    label,
    kind,
    usedPercent: meter.status === 'rate-limited' ? 100 : Math.min(meter.percent, 100),
    resetsAt: Number.isFinite(reset) && reset >= 0 ? reset : null,
    windowMinutes,
  }
}

interface UsageReading {
  readonly windows: ReadonlyArray<QuotaWindow>
  readonly extraUsage: ExtraUsage | null
  readonly reason: string | null
}

const unavailable = (why: string): UsageReading => ({ windows: [], extraUsage: null, reason: unreadOpencodeGo(why) })

/** Only an explicit API key can be sent here. Never inspect CLI profiles or use their credentials for usage reads. */
export const readOpencodeGoUsage = Effect.fn('opencode go usage read')(function* (input: {
  readonly client: HttpClient.HttpClient
  readonly key: Redacted.Redacted<string>
  readonly timeout: Duration.Input
}) {
  return yield* Effect.gen(function* () {
    const request = HttpClientRequest.get('https://opencode.ai/inference/go/v1/usage').pipe(HttpClientRequest.bearerToken(input.key))
    const response = yield* input.client.execute(request)
    if (response.status === 401) return unavailable('the key was refused (HTTP 401)')
    if (response.status === 403) {
      const body = yield* Effect.orElseSucceed(boundedText(response.stream, 64 * 1024), () => '')
      const message = decodeErrorReply(body)
      const why = message._tag === 'Some' ? message.value.error.message.slice(0, 200) : null
      return unavailable(why ?? 'HTTP 403')
    }
    if (response.status !== 200) return unavailable(`HTTP ${response.status}`)
    const body = yield* boundedText(response.stream, 64 * 1024)
    const document = yield* Schema.decodeUnknownEffect(Usage)(body)

    const windows = [
      windowOf('rolling', '5-hour limit', 'session', 300, document.usage.rolling),
      windowOf('weekly', 'Weekly limit', 'weekly', 10080, document.usage.weekly),
      windowOf('monthly', 'Monthly allowance', 'monthly', null, document.usage.monthly),
    ]
    return { windows, extraUsage: null, reason: null }
  }).pipe(
    Effect.scoped,
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'error', credentials: 'omit' }),
    Effect.catch(() => Effect.succeed(unavailable('the usage response could not be read'))),
    Effect.timeoutOrElse({ duration: input.timeout, orElse: () => Effect.succeed(unavailable('the usage request timed out')) }),
  )
})
