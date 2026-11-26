import { contribute, CurrentInvocation, definePlugin, type Participant, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Effect, Option, Schema } from 'effect'
import { Base64Url } from 'effect/encoding'
import { SqlClient } from 'effect/sql'
import { renderUnicodeCompact } from 'uqr'
import {
  WebFailure,
  type WebParticipant,
  webGuestLogin,
  webGuestRevoke,
  webGuestSessions,
  webLogin,
  webOpen,
  webRedeem,
  webRevoke,
  webServers,
  webSessions,
} from './contracts.ts'
import { resolveWebAppOptions, WebAppOptions, type WebAppOptions as WebAppSettings } from './settings.ts'
import { WebSessions } from './resolver.ts'
import { makeWebStore, migrations } from './store.ts'

/** `plugins.builtin.web-app.config` plus the seams the host (chunk B) and a test inject. */
export interface WebAppPluginOptions extends WebAppSettings {
  /** Test and host injection: a fixed or virtual clock. Omitted uses `Clock.currentTimeMillis`. */
  readonly now?: Effect.Effect<number> | undefined
  /**
   * The address the server actually bound (`host:port`), read at call time: the server binds after the plugins load,
   * and re-binds when `server.host`/`server.port` change.
   */
  readonly address?: Effect.Effect<Option.Option<string>> | undefined
  /** `server.host` and `server.port`, read at call time: the last fallback when the bound address is unknown. */
  readonly server?: Effect.Effect<{ readonly host: string; readonly port: number }> | undefined
  /** The server's exposure (`server.expose` + `@default`), for the missing-`@ui` warning. Omitted means unknown. */
  readonly exposure?: Effect.Effect<ReadonlyArray<string>> | undefined
  /**
   * The installation owner's credential, when `mao serve` minted it on a loopback or tailnet bind with the built-in
   * exposure: the owner's browser sessions reach `@ui` anyway, so their links carry no missing-`@ui` warning.
   */
  readonly owner?: { readonly participantId: string } | undefined
}

const tokenPrefix = 'mws_'
const rateWindowMillis = 60_000
const failedRedeemsPerMinute = 20
const dayMillis = 24 * 60 * 60 * 1000
const qrOptions = { ecc: 'M', border: 2 } as const
const exposeHint = 'Run `mao config set server.expose \'["@default","@ui"]\'` so the served page can call the UI operations.'

const failure = (message: string, hint: string) => new WebFailure({ message, hint })

const wildcardHosts = new Set(['', '0.0.0.0', '::', '[::]'])

/** `[::1]:8080` → `::1`; `127.0.0.1:8080` → `127.0.0.1`; `host` stays itself. */
const hostOf = (address: string): string => {
  if (address.startsWith('[')) {
    const end = address.indexOf(']')
    return end === -1 ? address : address.slice(1, end)
  }
  const at = address.lastIndexOf(':')
  return at === -1 ? address : address.slice(0, at)
}

const loopback = (host: string): boolean => host === 'localhost' || host === '::1' || host.startsWith('127.')

/** A tailnet origin (100.64.0.0/10, `fd7a:115c:a1e0::/48` or a `*.ts.net` name): plain http is the norm there. */
const tailnet = (host: string): boolean => {
  if (host.endsWith('.ts.net')) return true
  if (host.startsWith('fd7a:115c:a1e0:')) return true
  const octets = /^(\d{1,3})\.(\d{1,3})\./u.exec(host)
  return octets !== null && octets[1] === '100' && Number(octets[2]) >= 64 && Number(octets[2]) <= 127
}

const namedInsecureOrigin = (url: URL, allow: ReadonlyArray<string>): boolean =>
  allow.some(entry => {
    const candidate = entry.trim().toLowerCase()
    return candidate !== '' && (candidate === url.host.toLowerCase() || candidate === url.hostname.toLowerCase())
  })

const plainHttpRefusal = (url: URL) =>
  failure(
    `${url.origin} is plain HTTP outside loopback and the tailnet, so the login code and then the session token would travel in the clear`,
    'Serve https, or name this origin in plugins.builtin.web-app.config.allowInsecureOrigins (a LAN address, on a network you trust).',
  )

const insecureWarning = (url: URL) =>
  `plain HTTP over ${url.host}: the session token travels in the clear and the page shows a warning bar. Serve https (set plugins.builtin.web-app.config.publicUrl) when you can.`

const wildcardRefusal = () =>
  failure(
    'the server bound a wildcard address (0.0.0.0 or ::), which is not an origin a browser can open',
    "Pass --origin http://<this machine's address>:<port>, or set plugins.builtin.web-app.config.publicUrl.",
  )

/** The URL a browser will use, normalized to its origin, with the warning its scheme earned. */
const resolveOrigin = (
  origin: string,
  allowInsecureOrigins: ReadonlyArray<string>,
): Effect.Effect<{ readonly origin: string; readonly warnings: ReadonlyArray<string> }, WebFailure> =>
  Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () => new URL(origin),
      catch: cause =>
        failure(
          `the origin ${origin} is not a URL: ${cause instanceof Error ? cause.message : String(cause)}`,
          'Pass an http(s) URL, like https://cachyos.tail1234.ts.net:3000.',
        ),
    })
    const accepted = (warnings: ReadonlyArray<string>) => ({ origin: url.origin, warnings })
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      return yield* failure(`the origin ${origin} is not an http(s) URL`, 'Pass an http(s) URL, like https://cachyos.tail1234.ts.net:3000.')
    if (url.protocol === 'https:') return accepted([])
    if (loopback(url.hostname) || tailnet(url.hostname)) return accepted([])
    if (namedInsecureOrigin(url, allowInsecureOrigins)) return accepted([insecureWarning(url)])
    return yield* plainHttpRefusal(url)
  })

/** One rate-limit window: the timestamps inside it, newest last. */
const withinWindow = (times: ReadonlyArray<number>, now: number, window: number): ReadonlyArray<number> => times.filter(time => now - time < window)

/** Bounded maps: a caller that never returns cannot grow the process. Past this many keys, the oldest go first. */
const maxTracked = 10_000
const remember = <A>(map: Map<string, A>, key: string, value: A): void => {
  map.set(key, value)
  if (map.size <= maxTracked) return
  const oldest = map.keys().next()
  if (!oldest.done) map.delete(oldest.value)
}

const participantOf = (participant: Participant): WebParticipant => ({ id: participant.id, kind: participant.kind })

const invalidCode = () =>
  failure('this login link is not valid', 'It may have already been used, or expired after ten minutes. Run `mao web login` for a fresh one-use link.')

const exposures = exposeTools({
  name: 'web-app',
  entries: [
    {
      _tag: 'Tool',
      operation: webLogin.id,
      cli: { flags: { ttlSeconds: 'ttl', sessionDays: 'days', origin: 'origin' }, capabilities: [] },
      render: { _tag: 'Text', lines: ['web UI: {link}', 'one use, expires {expiresAt|time}.'] },
    },
    {
      _tag: 'Tool',
      operation: webSessions.id,
      cli: { flags: { includeRevoked: 'all' }, capabilities: [] },
      render: {
        _tag: 'Table',
        columns: [
          { label: 'id', value: '{id}' },
          { label: 'who', value: '{participant.id}' },
          { label: 'from', value: '{address|default:unknown}' },
          { label: 'last seen', value: '{lastSeenAt|time}' },
          { label: 'expires', value: '{expiresAt|time}' },
        ],
        empty: 'no browser session.',
      },
    },
    { _tag: 'Tool', operation: webRevoke.id, destructive: true, cli: { positional: ['id'], capabilities: [] } },
    {
      _tag: 'Tool',
      operation: webServers.id,
      cli: { capabilities: [] },
      render: {
        _tag: 'Table',
        columns: [
          { label: 'name', value: '{name}' },
          { label: 'url', value: '{url}' },
        ],
        empty: 'no server configured.',
      },
    },
    { _tag: 'Tool', operation: webOpen.id, cli: { positional: ['server'], capabilities: [] }, render: { _tag: 'Text', lines: ['open {link}'] } },
    { _tag: 'Internal', operation: webRedeem.id, reason: 'pre-auth: the /web/login route calls it as a service, so it is not offered as a tool' },
    {
      _tag: 'Internal',
      operation: webGuestLogin.id,
      reason: 'invite plumbing: the invites plugin shares the thread, then mints the guest link; in-process only, never a tool',
    },
    { _tag: 'Internal', operation: webGuestSessions.id, reason: 'invite plumbing: invites.list reads who joined an invitation; in-process only' },
    {
      _tag: 'Internal',
      operation: webGuestRevoke.id,
      reason: 'invite plumbing: invites.revoke ends the guests after unsharing the thread; in-process only',
    },
  ],
})

/**
 * The web UI a server serves (VISION §5.14): browser sessions minted from single-use links plus the list of servers
 * this installation signs into. A browser session acts as the participant who minted the link, with the server's normal
 * exposure, so the plugin never widens it. Off the request path it costs nothing.
 */
export const webAppPlugin = (options: WebAppPluginOptions = {}) =>
  definePlugin({
    id: 'web-app',
    version: '0.1.0',
    operations: [webLogin, webRedeem, webSessions, webRevoke, webServers, webOpen, webGuestLogin, webGuestSessions, webGuestRevoke],
    setup: Effect.gen(function* () {
      const settings = resolveWebAppOptions(yield* Schema.decodeUnknownEffect(WebAppOptions)(options))
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'web-app', migrations })
      const store = makeWebStore(sql)
      const { digest, random } = yield* WebSessions.crypto
      const now = options.now ?? Clock.currentTimeMillis

      const hash = WebSessions.hash(digest)
      const randomToken = (bytes: number) => Effect.map(random.randomBytes(bytes), Base64Url.encode)

      /** Failed redeems per address, in process memory: a restart resets the window, like every other in-memory limit. */
      const misses = new Map<string, ReadonlyArray<number>>()

      /** These warnings name what a minting session will lack: an owner session already has `@ui` through its credential. */
      const exposureWarnings = (participant: Participant): Effect.Effect<ReadonlyArray<string>> =>
        options.exposure === undefined
          ? Effect.succeed([])
          : Effect.map(options.exposure, exposure =>
              exposure.includes('@ui') || options.owner?.participantId === participant.id
                ? []
                : [`the served page needs "@ui" in server.expose. ${exposeHint}`],
            )

      /** The origin a browser reaches: the input, `publicUrl`, the bound address, then `server.host`/`server.port`. */
      const originOf = (input: { readonly origin?: string | undefined }) =>
        Effect.gen(function* () {
          const configured = input.origin ?? settings.publicUrl
          if (configured !== undefined) return yield* resolveOrigin(configured, settings.allowInsecureOrigins)
          const bound = options.address === undefined ? Option.none<string>() : yield* options.address
          if (Option.isSome(bound) && !wildcardHosts.has(hostOf(bound.value)))
            return yield* resolveOrigin(`http://${bound.value}`, settings.allowInsecureOrigins)
          if (options.server !== undefined) {
            const server = yield* options.server
            if (!wildcardHosts.has(server.host)) {
              const host = server.host.includes(':') ? `[${server.host}]` : server.host
              return yield* resolveOrigin(`http://${host}:${String(server.port)}`, settings.allowInsecureOrigins)
            }
          }
          return yield* wildcardRefusal()
        })

      const mintLink = (input: { readonly ttlSeconds?: number | undefined; readonly sessionDays?: number | undefined; readonly origin?: string | undefined }) =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const at = yield* now
          const resolved = yield* originOf(input)
          const ttlSeconds = input.ttlSeconds ?? settings.loginTtlSeconds
          const expiresAt = at + ttlSeconds * 1000
          const code = yield* randomToken(32)
          yield* store.pruneLogins(at)
          yield* store.insertLogin({
            codeHash: yield* hash(code),
            participant: participantOf(invocation.participant),
            sessionDays: input.sessionDays ?? settings.sessionDays,
            createdAt: at,
            expiresAt,
            participantPrefix: null,
            ceiling: null,
            maxUses: 1,
          })
          const link = `${resolved.origin}/#login=${code}`
          return {
            link,
            qr: renderUnicodeCompact(link, qrOptions),
            expiresAt,
            warnings: [...(yield* exposureWarnings(invocation.participant)), ...resolved.warnings],
          }
        }).pipe(Effect.withSpan('web login'))

      const redeemCode = (input: { readonly code: string; readonly userAgent?: string | undefined; readonly address?: string | undefined }) =>
        Effect.gen(function* () {
          const at = yield* now
          const address = input.address ?? 'unknown'
          const recent = withinWindow(misses.get(address) ?? [], at, rateWindowMillis)
          if (recent.length >= failedRedeemsPerMinute) {
            remember(misses, address, recent)
            return yield* failure(
              `too many failed sign-in attempts from ${address}`,
              `Wait a minute and retry: one address gets ${String(failedRedeemsPerMinute)} failed redeems a minute (HTTP 429), and a fresh link comes from \`mao web login\`.`,
            )
          }
          const consumed = yield* store.consumeLogin({ codeHash: yield* hash(input.code), at })
          if (Option.isNone(consumed)) {
            remember(misses, address, [...recent, at])
            return yield* invalidCode()
          }
          misses.delete(address)
          const token = `${tokenPrefix}${yield* randomToken(32)}`
          const expiresAt = at + consumed.value.sessionDays * dayMillis
          yield* store.insertSession({
            id: yield* randomToken(16),
            tokenHash: yield* hash(token),
            participant: consumed.value.participant,
            createdAt: at,
            expiresAt,
            userAgent: input.userAgent ?? null,
            address: input.address ?? null,
            ceiling: consumed.value.ceiling,
          })
          return { token, participant: consumed.value.participant, expiresAt }
        }).pipe(Effect.withSpan('web redeem'))

      const listSessions = (input: { readonly includeRevoked?: boolean | undefined }) =>
        Effect.gen(function* () {
          const at = yield* now
          return { sessions: yield* store.list({ includeRevoked: input.includeRevoked, now: at }) }
        }).pipe(Effect.withSpan('web sessions list'))

      const revokeSession = (input: { readonly id: string; readonly confirm: true }) =>
        Effect.gen(function* () {
          const at = yield* now
          return yield* store.revoke({ id: input.id, at })
        }).pipe(Effect.withSpan('web session revoke'))

      /**
       * One invitation's link: the shares are already in place, so every use becomes the next numbered guest, and the
       * session it mints carries `@guest`. The link opens the thread the invitation names.
       */
      const mintGuestLink = (input: {
        readonly prefix: string
        readonly ceiling: '@guest'
        readonly maxUses: number
        readonly ttlSeconds: number
        readonly thread: string
        readonly origin?: string | undefined
      }) =>
        Effect.gen(function* () {
          const at = yield* now
          const resolved = yield* originOf(input)
          const expiresAt = at + input.ttlSeconds * 1000
          const code = yield* randomToken(32)
          yield* store.pruneLogins(at)
          yield* store.insertLogin({
            codeHash: yield* hash(code),
            // The prefix stands in for the anonymous guest until a use numbers it.
            participant: { id: input.prefix, kind: 'human' },
            sessionDays: settings.sessionDays,
            createdAt: at,
            expiresAt,
            participantPrefix: input.prefix,
            ceiling: input.ceiling,
            maxUses: input.maxUses,
          })
          const link = `${resolved.origin}/?thread=${encodeURIComponent(input.thread)}#login=${code}`
          // A guest needs no `@ui`: the page calls the `@guest` family, so only the origin's own warning applies.
          return { link, expiresAt, warnings: [...resolved.warnings] }
        }).pipe(Effect.withSpan('web guest login'))

      const listGuestSessions = (input: { readonly prefix: string }) =>
        Effect.map(store.guestSessions(input.prefix), sessions => ({ sessions })).pipe(Effect.withSpan('web guest sessions'))

      const revokeGuests = (input: { readonly prefix: string }) =>
        Effect.flatMap(now, at => store.revokeGuests({ prefix: input.prefix, at })).pipe(Effect.withSpan('web guest revoke'))

      return [
        contribute(webLogin).impl({ name: 'web', strength: 'default', run: mintLink }),
        contribute(webRedeem).impl({ name: 'web', strength: 'default', run: redeemCode }),
        contribute(webSessions).impl({ name: 'sqlite', strength: 'default', run: listSessions }),
        contribute(webRevoke).impl({ name: 'sqlite', strength: 'default', run: revokeSession }),
        contribute(webGuestLogin).impl({ name: 'web', strength: 'default', run: mintGuestLink }),
        contribute(webGuestSessions).impl({ name: 'sqlite', strength: 'default', run: listGuestSessions }),
        contribute(webGuestRevoke).impl({ name: 'sqlite', strength: 'default', run: revokeGuests }),
        whenLoaded(exposures),
      ]
    }),
  })
