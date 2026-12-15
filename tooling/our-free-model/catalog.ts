import { Effect, Option, Redacted, Schema, Stream } from 'effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'

/**
 * The setup helper for the Our Free Model route: read the standalone gateway's bounded `/v1/models` listing, keep only
 * the ids this repository pinned from the audited upstream revision, and emit one `models.accounts` stanza for the
 * generic OpenAI-compatible provider notrecode already ships.
 *
 * Adopted from `Ebony-Vinyl/dsh-our-free-model` (MIT): its standalone local service (`packages/standalone`), which
 * speaks OpenAI-compatible `/v1/models` and `/v1/chat/completions` on loopback with its own data directory and its own
 * API key. Not ported: the channel logins, EAC authorization, updater, relays and the account pool. The two lanes this
 * route may use are the keyless ones — the anonymous free lane and Kilo's free pool — because they answer with no
 * per-user credential. Free means free, not private: the upstream provider may log, rate-limit or withdraw a free model,
 * and its own model cards say so. Send nothing sensitive through this route.
 *
 * Nothing here writes configuration: it returns the stanza, and the user decides where it goes.
 */

/** The provider prefix the emitted stanza serves: a custom OpenAI-compatible provider, not one this repository ships. */
export const providerId = 'our-free-model'

/**
 * The reference the stanza carries. The key is a gateway-only credential the user provisions (the standalone's
 * `forwardKey`), resolved server-side under this alias; it is never the DSH provider token and never written here.
 */
export const defaultSecretRef = 'secret:OUR_FREE_MODEL_KEY'

/** How much of a listing is read before the helper refuses: the audited roster is a few kilobytes. */
const defaultMaxBytes = 256 * 1024

/** How many rows a listing may carry before the helper refuses: the audited roster is 23 pinned ids. */
const defaultMaxRows = 500

/**
 * The audited upstream, pinned. `GET /v1/models` on the standalone service requires `Authorization: Bearer <forwardKey>`
 * and answers `{ object: 'list', data: [{ id, object: 'model', created, owned_by: 'our-free-model' }] }`
 * (`src/forward.js`); the two keyless lanes are `channel: 'anonymous'` and `channel: 'kilo'` (`src/catalog.js`,
 * `src/kilo.js`), and every other row belongs to a credentialed channel, the EAC lane or a paid id.
 */
export const upstream = {
  repository: 'Ebony-Vinyl/dsh-our-free-model',
  license: 'MIT',
  release: '2.9.2',
  revision: '2a4581aa039a5786322dd682a82184bb565f5679',
  auditedOn: '2026-12-01',
  standaloneEntry: 'packages/standalone/cli.mjs',
  listener: 'GET /v1/models',
} as const

export interface PinnedModel {
  /** The gateway's own model id, exactly as `/v1/models` names it: slashes and a `:free` suffix stay. */
  readonly id: string
  /** The keyless lane that serves the id: a channel login, the EAC lane and the paid pool are not these. */
  readonly lane: 'anonymous' | 'kilo'
  /** The model family, for the report a caller shows: a family that is absent is reported, never replaced by a paid id. */
  readonly family: string
}

/**
 * The free roster of the audited revision, pinned. Every id came from the standalone's own roster files for the two
 * keyless lanes on the audit date (release 2.9.2 at revision above): the anonymous lane's ids (including the ones
 * upstream's `ALWAYS_FREE` table marks keyless without a `-free` suffix) and Kilo's `isFree` pool.
 * `stealth/glyph-cluster` is deliberately not pinned: Kilo listed it without a free marker and upstream's own tables do
 * not call it keyless, so it may be a paid id that answers 401 keyless. This route only pins what it can attribute to a
 * keyless lane, and reports everything else it saw as ignored.
 */
export const pinnedModels: ReadonlyArray<PinnedModel> = [
  // Keyless without a `-free` suffix: upstream's own `ALWAYS_FREE` table (`src/catalog.js`) lists it, and the standalone's
  // live roster served it on the audit date.
  { id: 'big-pickle', lane: 'anonymous', family: 'Big Pickle' },
  { id: 'deepseek-v4.1-flash-free', lane: 'anonymous', family: 'DeepSeek V4.1 Flash' },
  { id: 'mimo-v2.6-flash-free', lane: 'anonymous', family: 'MiMo' },
  { id: 'nemotron-3.5-super-vl-free', lane: 'anonymous', family: 'Nemotron' },
  { id: 'nemotron-3.5-lightning-free', lane: 'anonymous', family: 'Nemotron' },
  { id: 'iceman-free', lane: 'anonymous', family: 'Iceman' },
  { id: 'beam-free', lane: 'anonymous', family: 'Beam' },
  { id: 'flint-40b-free', lane: 'anonymous', family: 'Flint' },
  { id: 'jev-1.13-free', lane: 'anonymous', family: 'JEV' },
  { id: 'hy4-flash-free', lane: 'anonymous', family: 'HY4' },
  { id: 'seaglass-alpha-free', lane: 'anonymous', family: 'Seaglass' },
  { id: 'kilo-auto/free', lane: 'kilo', family: 'Kilo Auto' },
  { id: 'scaledown/toolcall:free', lane: 'kilo', family: 'Kilo Toolcall' },
  { id: 'baidu/ernie-5.5-flash-preview:free', lane: 'kilo', family: 'Kilo ERNIE' },
  { id: 'liquid/lfm-3-1.7b:free', lane: 'kilo', family: 'Kilo LFM' },
  { id: 'particle-ai/particle-1:free', lane: 'kilo', family: 'Kilo Particle' },
  { id: 'recursive/flint-v1.0:free', lane: 'kilo', family: 'Kilo Flint' },
  { id: 'nvidia/nemotron-3.5-super-vl:free', lane: 'kilo', family: 'Kilo Nemotron' },
  { id: 'nvidia/nemotron-3.5-lightning:free', lane: 'kilo', family: 'Kilo Nemotron' },
  { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', lane: 'kilo', family: 'Kilo Nemotron' },
  { id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', lane: 'kilo', family: 'Kilo Nemotron' },
  { id: 'openrouter/free', lane: 'kilo', family: 'Kilo OpenRouter' },
  { id: 'reflection/beam-free', lane: 'kilo', family: 'Kilo Beam' },
]

const pinnedById: ReadonlyMap<string, PinnedModel> = new Map(pinnedModels.map(model => [model.id, model]))

/**
 * Why the helper refused. Every reason has a recovery path: the hint says what to change, in the user's words
 * (`plans/27-obvious.md`: never a dead end, never "edit this JSON").
 */
const SetupRefusalReason = Schema.Literals(['endpoint', 'missing-key', 'redirect', 'unauthenticated', 'unreachable', 'oversized', 'malformed', 'empty'])
type SetupRefusalReason = typeof SetupRefusalReason.Type

export class SetupRefused extends Schema.TaggedError<SetupRefused>()('SetupRefused', {
  reason: SetupRefusalReason,
  /** What was wrong, in words. Never carries the key. */
  message: Schema.String,
  /** What to change or do next. */
  hint: Schema.String,
}) {}

/** One `models.accounts` row: what `plugins.builtin.models.config` takes for a custom OpenAI-compatible provider. */
interface FreeAccount {
  readonly id: typeof providerId
  readonly provider: typeof providerId
  /** Always a `secret:` reference: the stanza is shareable, the key is not in it. */
  readonly apiKey: string
  /** The gateway's loopback `/v1` base. */
  readonly baseUrl: string
  /** The pinned free ids this gateway served, in the pinned order. */
  readonly models: ReadonlyArray<string>
}

/** A listing row the helper did not emit, and why: an id outside the pinned roster, or a pinned id on another lane. */
interface IgnoredRow {
  readonly id: string
  readonly reason: 'not-pinned' | 'lane-mismatch'
}

export interface Discovery {
  readonly account: FreeAccount
  /** The pinned models this gateway served. */
  readonly served: ReadonlyArray<PinnedModel>
  /** The pinned models it did not serve: a withdrawn, throttled or region-limited family, reported and not replaced. */
  readonly absent: ReadonlyArray<PinnedModel>
  readonly ignored: ReadonlyArray<IgnoredRow>
}

export interface SetupInput {
  /** The standalone's loopback `/v1` address, e.g. `http://127.0.0.1:18900/v1`. */
  readonly endpoint: string
  /** The gateway-only key, as a `Redacted`: read from the environment, never logged. */
  readonly apiKey: Redacted.Redacted<string>
  /** The reference the stanza carries. Defaults to {@link defaultSecretRef}. */
  readonly secretRef?: string
  readonly maxBytes?: number
  readonly maxRows?: number
}

const refused = (reason: SetupRefusalReason, message: string, hint: string) => new SetupRefused({ reason, message, hint })

const loopbackHosts: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost'])

/** A URL this helper can inspect, or `undefined` when the text is not one. */
const parseUrl = (text: string): URL | undefined => {
  try {
    return new URL(text)
  } catch {
    return undefined
  }
}

/**
 * The loopback `/v1` base a stanza may name, or why the endpoint cannot be one. Checked before any request: a wildcard
 * bind, a LAN address or a public host is refused, so a gateway a client can reach from another machine is never
 * adopted by accident, and the key in the environment is never sent to it.
 */
const baseOf = (endpoint: string): Effect.Effect<string, SetupRefused> => {
  const parsed = parseUrl(endpoint.trim())
  const hint = 'Pass the address the standalone service prints, e.g. http://127.0.0.1:18900/v1 — the export line it prints ends in /v1.'
  if (parsed === undefined) return Effect.fail(refused('endpoint', 'the endpoint is not a URL', hint))
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    return Effect.fail(refused('endpoint', `the endpoint uses ${parsed.protocol}, not http or https`, hint))
  if (parsed.username !== '' || parsed.password !== '')
    return Effect.fail(
      refused('endpoint', 'the endpoint carries credentials in its URL', 'Keep the key out of the URL and pass it as a secret: reference instead.'),
    )
  if (parsed.search !== '' || parsed.hash !== '') return Effect.fail(refused('endpoint', 'the endpoint carries a query or a fragment', hint))
  if (!loopbackHosts.has(parsed.hostname))
    return Effect.fail(
      refused(
        'endpoint',
        `${parsed.hostname} is not a loopback host`,
        'Run the standalone service on 127.0.0.1 (its default) and pass that address. The gateway’s LAN relay is a separate opt-in and is not this route.',
      ),
    )
  if (parsed.pathname.replace(/\/+$/u, '') !== '/v1') return Effect.fail(refused('endpoint', `the endpoint path is "${parsed.pathname}", not "/v1"`, hint))
  return Effect.succeed(`${parsed.origin}/v1`)
}

/** One row of `/v1/models`; `channel`/`x_ofm_channel` only when a gateway names the lane it served the row from. */
const ListingRow = Schema.Struct({
  id: Schema.NonEmptyString,
  channel: Schema.optionalKey(Schema.String),
  x_ofm_channel: Schema.optionalKey(Schema.String),
})

const Listing = Schema.Struct({
  object: Schema.optionalKey(Schema.String),
  data: Schema.Array(ListingRow),
})

const decodeListing = Schema.decodeUnknownOption(Schema.fromJsonString(Listing))

const malformed = (message: string) =>
  refused(
    'malformed',
    message,
    'Check that the address is the standalone service’s own /v1 (its /health route answers without a key); a different service on that port answers a shape this helper cannot read.',
  )

interface Bounded {
  readonly bytes: number
  readonly parts: ReadonlyArray<Uint8Array>
}

/** Reads at most `maxBytes` of the body: a listing that outgrows the bound is refused, not buffered. */
const readBounded = Effect.fn('our free model read listing')(function* (response: HttpClientResponse.HttpClientResponse, maxBytes: number) {
  const declared = response.headers['content-length']
  if (declared !== undefined && Number(declared) > maxBytes)
    return yield* Effect.fail(
      refused(
        'oversized',
        `the listing declares ${declared} bytes, over the ${maxBytes}-byte bound`,
        'Raise maxBytes only if the gateway legitimately serves a bigger roster.',
      ),
    )
  const chunks = yield* response.stream.pipe(
    Stream.runFoldEffect(
      (): Bounded => ({ bytes: 0, parts: [] }),
      (total, chunk) =>
        total.bytes + chunk.length > maxBytes
          ? Effect.fail(refused('oversized', `the listing passed ${maxBytes} bytes`, 'Raise maxBytes only if the gateway legitimately serves a bigger roster.'))
          : Effect.succeed({ bytes: total.bytes + chunk.length, parts: [...total.parts, chunk] }),
    ),
    Effect.catchTag('HttpClientError', error =>
      Effect.fail(
        refused(
          'unreachable',
          `the listing could not be read: ${error.message}`,
          'Check that the standalone service is running and its port is the one printed at startup.',
        ),
      ),
    ),
  )

  const body = new Uint8Array(chunks.bytes)
  let offset = 0
  for (const part of chunks.parts) {
    body.set(part, offset)
    offset += part.length
  }
  return new TextDecoder().decode(body)
})

const statusRefusal = (status: number) => {
  if (status === 401 || status === 403)
    return refused(
      'unauthenticated',
      `the gateway rejected the key (HTTP ${status})`,
      'The key is the standalone’s own API key, printed at startup as the path of the file that holds it: export that value as the variable the stanza’s secret: reference names.',
    )
  return refused(
    'unreachable',
    `the gateway answered HTTP ${status}`,
    'Check that the service is the standalone gateway and that it is switched on in its console.',
  )
}

/**
 * Reads the gateway's listing and returns the stanza plus what it left out. Fails, with no result at all, when the
 * endpoint is not a loopback `/v1`, the key is empty, the gateway redirects, rejects the key, cannot be reached, or
 * answers a listing that is oversized, malformed or carries none of the pinned free ids.
 */
export const discoverFreeAccount: (input: SetupInput) => Effect.Effect<Discovery, SetupRefused, HttpClient.HttpClient> = Effect.fn(
  'our free model discover account',
)(function* (input: SetupInput) {
  const key = Redacted.value(input.apiKey)
  if (key.trim() === '')
    return yield* Effect.fail(
      refused(
        'missing-key',
        'no gateway key was given',
        'Read the standalone’s key from the file it prints at startup and pass it in as a value; the stanza keeps only the secret: reference.',
      ),
    )
  const baseUrl = yield* baseOf(input.endpoint)
  const maxBytes = input.maxBytes ?? defaultMaxBytes
  const maxRows = input.maxRows ?? defaultMaxRows
  const requested = `${baseUrl}/models`
  const client = yield* HttpClient.HttpClient
  const response = yield* client
    .execute(
      HttpClientRequest.get(requested).pipe(
        HttpClientRequest.setHeader('authorization', `Bearer ${key}`),
        HttpClientRequest.setHeader('accept', 'application/json'),
      ),
    )
    .pipe(
      Effect.catchTag('HttpClientError', error =>
        Effect.fail(
          refused(
            'unreachable',
            `the gateway could not be reached: ${error.message}`,
            'Start the standalone service and pass the port it printed; nothing was sent anywhere else.',
          ),
        ),
      ),
    )
  // A redirect would move the key to a host this helper never checked: the terminal answer must be the endpoint itself.
  const web = HttpClientResponse.toWeb(response)
  if (response.status >= 300 && response.status < 400)
    return yield* Effect.fail(
      refused(
        'redirect',
        `the gateway redirected (HTTP ${response.status})`,
        'Point the stanza at the address that answers directly; a redirect could send the key to another host.',
      ),
    )
  if ((Option.isSome(web) && web.value.redirected) || (response.url !== '' && response.url !== requested))
    return yield* Effect.fail(
      refused(
        'redirect',
        `the gateway answered from ${response.url === '' ? 'elsewhere' : response.url}`,
        'Point the stanza at the address that answers directly; a redirect could send the key to another host.',
      ),
    )
  if (response.status < 200 || response.status >= 300) return yield* Effect.fail(statusRefusal(response.status))
  const text = yield* readBounded(response, maxBytes)
  const listing = decodeListing(text)
  if (Option.isNone(listing)) return yield* Effect.fail(malformed('the listing is not a JSON model list'))
  const { object, data } = listing.value
  if (object !== undefined && object !== 'list') return yield* Effect.fail(malformed(`the listing names object "${object}", not "list"`))
  if (data.length > maxRows)
    return yield* Effect.fail(
      refused(
        'oversized',
        `the listing carries ${data.length} rows, over the ${maxRows}-row bound`,
        'Raise maxRows only if the gateway legitimately serves a bigger roster.',
      ),
    )

  const seen = new Set<string>()
  const served: Array<PinnedModel> = []
  const ignored: Array<IgnoredRow> = []
  for (const row of data) {
    const pinned = pinnedById.get(row.id)
    if (pinned === undefined) {
      ignored.push({ id: row.id, reason: 'not-pinned' })
      continue
    }
    const declared = row.channel ?? row['x_ofm_channel']
    if (declared !== undefined && declared !== pinned.lane) {
      ignored.push({ id: row.id, reason: 'lane-mismatch' })
      continue
    }
    if (seen.has(row.id)) continue
    seen.add(row.id)
    served.push(pinned)
  }
  // The stanza lists the roster in pinned order, not the gateway's: two runs against one revision emit one stanza.
  const emitted = pinnedModels.filter(model => seen.has(model.id))
  if (emitted.length === 0)
    return yield* Effect.fail(
      refused(
        'empty',
        `the gateway served none of the ${pinnedModels.length} pinned free ids`,
        `This gateway is not on the audited roster (${upstream.repository} ${upstream.release}). Check its version and its lanes, and do not substitute a paid id.`,
      ),
    )

  return {
    account: { id: providerId, provider: providerId, apiKey: input.secretRef ?? defaultSecretRef, baseUrl, models: emitted.map(model => model.id) },
    served: emitted,
    absent: pinnedModels.filter(model => !seen.has(model.id)),
    ignored,
  }
})
