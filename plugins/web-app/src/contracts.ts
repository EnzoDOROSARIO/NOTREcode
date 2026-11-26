import { defineOperation, participantKinds } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * The web UI's own credentials (VISION §5.14): a browser never holds `server.tokens` or a long-lived installation
 * secret. A one-time link, carried in the URL fragment so it never reaches a server log or a `Referer`, trades for a
 * revocable session token; the session acts as the participant who minted the link.
 */

const Millis = Schema.Int

const Bounded = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max))

/** A `secret:ALIAS` reference, the only spelling a stored credential may take. */
export const SecretRef = Schema.String.check(Schema.isPattern(/^secret:/u, { message: 'a secret:ALIAS reference' }))

/**
 * An http(s) URL, as a string (the contract crosses processes; the route and the CLI carry the text). Filtered here so
 * a hostile remote cannot answer a `javascript:` link.
 */
export const WebUrl = Schema.String.check(
  Schema.makeFilter(value => {
    try {
      const url = new URL(value)
      return url.protocol === 'http:' || url.protocol === 'https:' || 'an http(s) URL, like https://cachyos.tail1234.ts.net:3000'
    } catch {
      return 'an http(s) URL, like https://cachyos.tail1234.ts.net:3000'
    }
  }),
)
export type WebUrl = typeof WebUrl.Type

/** Who a session speaks for: the id and kind of the participant who minted its login link. */
export const WebParticipant = Schema.Struct({ id: Schema.String, kind: Schema.Literals(participantKinds) })
export type WebParticipant = typeof WebParticipant.Type

/** What a caller may see of a session. Never the token, never its hash. */
export const WebSession = Schema.Struct({
  id: Schema.String,
  participant: WebParticipant,
  createdAt: Millis,
  /** Last time the session authenticated a call; `null` until its first call. */
  lastSeenAt: Schema.NullOr(Millis),
  expiresAt: Millis,
  revokedAt: Schema.NullOr(Millis),
  userAgent: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
  address: Schema.NullOr(Schema.String.check(Schema.isMaxLength(100))),
})
export type WebSession = typeof WebSession.Type

/** Why a web call failed. The route answers 401 for every one of these: a browser sees a refusal and its hint. */
export class WebFailure extends Schema.TaggedError<WebFailure>()('WebFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const webLogin = defineOperation({
  id: 'web.login',
  kind: 'mutation',
  description:
    "Mint a single-use browser login link for this server's web UI: the code lives 10 minutes and is stored only as a hash. Runs only when the user asked.",
  input: Schema.Struct({
    /** How long the link stays redeemable. Default `loginTtlSeconds` (600). */
    ttlSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 3_600 }))),
    /** How long the session it trades for lives. Default `sessionDays` (30). */
    sessionDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))),
    /** The origin the browser reaches (`https://cachyos.tail1234.ts.net:3000`). Default `publicUrl`, the bound address. */
    origin: Schema.optionalKey(WebUrl),
  }),
  output: Schema.Struct({
    /** `<origin>/#login=<code>`: the fragment never reaches a server log or a `Referer`. */
    link: Schema.String,
    /** The link as a Unicode terminal QR code, to scan with a phone. */
    qr: Schema.String,
    expiresAt: Millis,
    /** What a person must fix before the link works, in their terms (an insecure origin, a missing `@ui` exposure). */
    warnings: Schema.Array(Schema.String),
  }),
  error: WebFailure,
})

export const webRedeem = defineOperation({
  id: 'web.redeem',
  kind: 'mutation',
  description:
    'Exchange a one-time login code for a browser session token. The /web/login route calls it; a code works once, expires in ten minutes and is rate limited per address.',
  input: Schema.Struct({
    code: Bounded(100),
    userAgent: Schema.optionalKey(Bounded(200)),
    address: Schema.optionalKey(Bounded(100)),
  }),
  output: Schema.Struct({ token: Schema.String, participant: WebParticipant, expiresAt: Millis }),
  error: WebFailure,
})

export const webSessions = defineOperation({
  id: 'web.sessions',
  kind: 'query',
  description: 'The browser sessions minted from login links: who, from where, when last seen, revoked or not. Never returns a token. Read-only.',
  input: Schema.Struct({ includeRevoked: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Struct({ sessions: Schema.Array(WebSession) }),
  error: WebFailure,
})

export const webRevoke = defineOperation({
  id: 'web.revoke',
  kind: 'mutation',
  description:
    'End a browser session: its next call is refused and it can no longer list threads. Cannot be undone (mint a new link). Runs only when the user asked.',
  input: Schema.Struct({ id: Bounded(100), confirm: Schema.Literal(true) }),
  output: WebSession,
  error: WebFailure,
})

export const webServers = defineOperation({
  id: 'web.servers',
  kind: 'query',
  description: 'The servers this installation can sign into, by name: their URLs, never their tokens. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({ servers: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String })) }),
  error: WebFailure,
})

export const webOpen = defineOperation({
  id: 'web.open',
  kind: 'mutation',
  description:
    'Ask a configured server to mint a login link and return it, so the browser can navigate there. The stored token never leaves the server. Runs only when the user asked.',
  input: Schema.Struct({ server: Bounded(80) }),
  output: Schema.Struct({ link: Schema.String, expiresAt: Millis }),
  error: WebFailure,
})

export const operations = [webLogin, webRedeem, webSessions, webRevoke, webServers, webOpen] as const
