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
} as const

export interface ResolvedWebAppOptions {
  readonly publicUrl: string | undefined
  readonly servers: ReadonlyArray<WebServer>
  readonly loginTtlSeconds: number
  readonly sessionDays: number
  readonly allowInsecureOrigins: ReadonlyArray<string>
}

export const resolveWebAppOptions = (options: WebAppOptions): ResolvedWebAppOptions => ({
  publicUrl: options.publicUrl,
  servers: options.servers ?? [],
  loginTtlSeconds: options.loginTtlSeconds ?? webAppDefaults.loginTtlSeconds,
  sessionDays: options.sessionDays ?? webAppDefaults.sessionDays,
  allowInsecureOrigins: options.allowInsecureOrigins ?? [],
})
