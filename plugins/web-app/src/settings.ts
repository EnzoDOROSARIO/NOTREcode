import { Schema } from 'effect'
import { SecretRef, WebUrl } from './contracts.ts'

/** One server this installation can sign into: its name, address and the `secret:ALIAS` its token resolves from. */
export const WebServer = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  url: WebUrl,
  token: SecretRef,
})
export type WebServer = typeof WebServer.Type

/**
 * `plugins.builtin.web-app.config`: the settings the served web UI reads. Every field has a default, so `{}` works: a
 * server that never serves the UI (`@ui` left out of `server.expose`) pays nothing beyond decoding this.
 */
export const WebAppOptions = Schema.Struct({
  /** The origin a browser reaches this server at, when the bound address is not it (a VPS, a reverse proxy, a tailnet name). */
  publicUrl: Schema.optionalKey(WebUrl).annotate({
    description: 'The origin a browser reaches this server at, when the bound address is not it (a VPS, a reverse proxy, a tailnet name).',
  }),
  /** Servers shown by `web.servers` and reached by `web.open` (`mao web open <name>`). */
  servers: Schema.optionalKey(Schema.Array(WebServer).check(Schema.isMaxLength(32))).annotate({
    description: 'Servers shown by `web.servers` and reached by `web.open` (`mao web open <name>`).',
  }),
  /** How long a login link stays redeemable. Default 600. */
  loginTtlSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 3_600 }))).annotate({
    description: 'How long a login link stays redeemable. Default 600.',
  }),
  /** How long a browser session lives. Default 30. */
  sessionDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))).annotate({
    description: 'How long a browser session lives. Default 30.',
  }),
  /**
   * The longest a browser session may live, and the lifetime `web.extend` may reach without a person's approval. Default
   * `sessionDays` (30), so a ceiling that was never configured changes nothing.
   */
  sessionMaxDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 }))).annotate({
    description: 'The longest a browser session may live, and the lifetime `web.extend` may reach without a person’s approval. Default: `sessionDays` (30).',
  }),
  /**
   * How long a browser session may go unused before it is signed out, in hours, counted from its last authenticated call
   * (or its creation while it was never used). Unset — the default — means no idle window at all: a browser left open
   * over a night keeps its session until it expires. 8 is the usual choice for a laptop that may be lost.
   */
  sessionIdleHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 720 }))).annotate({
    description:
      'How long a browser session may go unused before it is signed out, in hours (1–720), counted from its last authenticated call. Unset means no idle window: a session lives until it expires.',
  }),
  /** How long an owner-approved sign-in request stays open. Default 300 (five minutes). */
  requestTtlSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600 }))).annotate({
    description: 'How long a sign-in request the served page creates stays open before it expires. Default 300 (five minutes).',
  }),
  /** How many pending sign-in requests one address may hold. Default 5. */
  requestLimitPerAddress: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))).annotate({
    description: 'How many pending sign-in requests one address may hold at once. Default 5; more are refused with HTTP 429.',
  }),
  /** How many pending sign-in requests the installation may hold. Default 20. */
  requestLimit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))).annotate({
    description: 'How many pending sign-in requests this installation may hold at once. Default 20; more are refused with HTTP 429.',
  }),
  /**
   * Hosts (`host` or `host:port`) whose plain-HTTP origin mints links anyway: loopback and tailnet origins need no
   * entry. The page shows a warning bar for such an origin, since the session token then travels in the clear.
   */
  allowInsecureOrigins: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100))).check(Schema.isMaxLength(32)),
  ).annotate({
    description:
      'Hosts (`host` or `host:port`) whose plain-HTTP origin mints links anyway: loopback and tailnet origins need no entry. The page shows a warning bar for such an origin, since the session token then travels in the clear.',
  }),
})
export type WebAppOptions = typeof WebAppOptions.Type

export const webAppDefaults = {
  loginTtlSeconds: 600,
  sessionDays: 30,
  requestTtlSeconds: 300,
  requestLimitPerAddress: 5,
  requestLimit: 20,
} as const

export interface ResolvedWebAppOptions {
  readonly publicUrl: string | undefined
  readonly servers: ReadonlyArray<WebServer>
  readonly loginTtlSeconds: number
  readonly sessionDays: number
  readonly sessionMaxDays: number
  /** Hours a session may go unused before it is refused; `undefined` when this installation configured no idle window. */
  readonly sessionIdleHours: number | undefined
  readonly requestTtlSeconds: number
  readonly requestLimitPerAddress: number
  readonly requestLimit: number
  readonly allowInsecureOrigins: ReadonlyArray<string>
}

export const resolveWebAppOptions = (options: WebAppOptions): ResolvedWebAppOptions => ({
  publicUrl: options.publicUrl,
  servers: options.servers ?? [],
  loginTtlSeconds: options.loginTtlSeconds ?? webAppDefaults.loginTtlSeconds,
  sessionDays: options.sessionDays ?? webAppDefaults.sessionDays,
  // A ceiling nobody configured is today's lifetime: an extension may reach the same 30 days a fresh login link gets.
  sessionMaxDays: options.sessionMaxDays ?? options.sessionDays ?? webAppDefaults.sessionDays,
  // Deliberately no default: an idle window that nobody configured would sign people out of a page they left open.
  sessionIdleHours: options.sessionIdleHours,
  requestTtlSeconds: options.requestTtlSeconds ?? webAppDefaults.requestTtlSeconds,
  requestLimitPerAddress: options.requestLimitPerAddress ?? webAppDefaults.requestLimitPerAddress,
  requestLimit: options.requestLimit ?? webAppDefaults.requestLimit,
  allowInsecureOrigins: options.allowInsecureOrigins ?? [],
})
