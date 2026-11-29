import { localParticipant, type Participant } from '@maocode/kernel'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { ConfiguredParticipant, defaultExposure } from './config.ts'
import { ConfigStores, type JsonObject } from './config-store.ts'
import { adminExposure, exposureOf, uiExposure } from './exposure.ts'
import { HomeSecrets } from './secrets.ts'

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json))

const StoredToken = Schema.Struct({ token: Schema.String, participant: ConfiguredParticipant })

const randomToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('')

const ipv4 = (host: string): ReadonlyArray<number> | undefined => {
  const parts = host.split('.')
  if (parts.length !== 4) return undefined
  const octets = parts.map(part => (/^\d{1,3}$/u.test(part) ? Number(part) : Number.NaN))
  return octets.every(octet => Number.isInteger(octet) && octet >= 0 && octet <= 255) ? octets : undefined
}

export interface OwnerToken {
  readonly minted: boolean
  /** The `secret:ALIAS` reference recorded under `server.tokens`; never the value. */
  readonly token: string
  readonly participant: Participant
}

/** The installation's server owner token: where it lives, when an address may mint it, and the minting itself. */
export class OwnerTokens {
  /** The alias the minted owner token is stored under, as a file in `<home>/secrets` and as `secret:SERVER_OWNER`. */
  static readonly alias = 'SERVER_OWNER'

  /** The `secret:ALIAS` reference the minted owner token is recorded under: how a config names the owner's credential. */
  static readonly reference = `secret:${OwnerTokens.alias}`

  /**
   * An address `mao serve` may bind without asking for a token first: loopback, or a tailnet address (CGNAT 100.64/10 or
   * a MagicDNS `*.ts.net` name). Anything else can be reached from a network the owner did not name, so the server must
   * keep refusing an empty `server.tokens` there.
   */
  static readonly isConnectableHost = (host: string): boolean => {
    const normalized = host.toLowerCase().replace(/^\[/u, '').replace(/\]$/u, '')
    if (normalized === 'localhost' || normalized.endsWith('.localhost')) return true
    if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') return true
    if (normalized.endsWith('.ts.net')) return true
    const octets = ipv4(normalized)
    if (octets === undefined) return false
    if (octets[0] === 127) return true
    // 100.64.0.0/10: the tailnet range. 100 at any other second octet is public.
    return octets[0] === 100 && octets[1] !== undefined && octets[1] >= 64 && octets[1] <= 127
  }

  /** The participant an installation serves as: its configured one, else the local participant. */
  static readonly participantOf = (installation: Readonly<Record<string, Schema.Json>>): Participant => {
    const configured = installation['participant']
    const decoded = configured === undefined ? undefined : Option.getOrUndefined(Schema.decodeUnknownOption(ConfiguredParticipant)(configured))
    return decoded ?? { id: localParticipant.id, kind: localParticipant.kind }
  }

  /**
   * Ensures this installation has an owner token for its server. With `server.tokens` already set it reports the first
   * entry unchanged; with none it mints a random value, writes it to `<home>/secrets/SERVER_OWNER` (0600) and records
   * `{ token: "secret:SERVER_OWNER", participant }` under `server.tokens`, so the token survives a restart without an
   * exported variable. The value never crosses this boundary.
   */
  static readonly ensure = (options: {
    readonly home: string
    readonly participant: Participant
  }): Effect.Effect<OwnerToken, unknown, FileSystem.FileSystem | Path.Path> =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const store = yield* ConfigStores.file({ home: options.home })
      const document = Option.getOrElse(yield* store.read({ scope: 'installation' }), (): JsonObject => ({}))
      const server = isRecord(document['server']) ? document['server'] : {}
      const stored = Array.isArray(server['tokens']) ? server['tokens'] : []
      const first = stored.flatMap(entry => (isRecord(entry) ? [entry] : []))[0]
      const decoded = first === undefined ? undefined : Option.getOrUndefined(Schema.decodeUnknownOption(StoredToken)(first))
      if (decoded !== undefined) return { minted: false, token: decoded.token, participant: decoded.participant } satisfies OwnerToken
      const token = OwnerTokens.reference
      yield* HomeSecrets.write({ directory: path.join(options.home, 'secrets'), alias: OwnerTokens.alias, value: randomToken() })
      const next: JsonObject = {
        ...document,
        server: { ...server, tokens: [{ token, participant: { id: options.participant.id, kind: options.participant.kind } }] },
      }
      yield* store.write({ scope: 'installation' }, next)
      return { minted: true, token, participant: options.participant } satisfies OwnerToken
    }).pipe(Effect.withSpan('server owner token'))
}

/** The owner credential's own scope: the participant it speaks for and the groups it may use beyond `server.expose`. */
export interface OwnerAuthority {
  /** The participant the minted owner token speaks for; its browser sessions inherit the same authority. */
  readonly participantId: string
  /**
   * `@default`, `@ui` and `@admin`, expanded, plus the approval mode the owner's own page sets on a thread: the
   * installation owner has locally, on this machine, what a local CLI call has.
   */
  readonly granted: ReadonlySet<string>
}

/** The slice of the installation config the owner's scope depends on; `Pick<MaocodeConfig, 'server'>` satisfies it. */
export interface OwnerAuthorityConfig {
  readonly server: {
    readonly host: string
    readonly expose: ReadonlyArray<string>
    readonly tokens: ReadonlyArray<{ readonly token: string; readonly participant: Pick<Participant, 'id'> }>
  }
}

/**
 * What the minted owner credential adds beside the three visible groups: the approval mode a thread's tools run under,
 * and saving a profile from Settings. None of the ids is in `@default`, `@ui`, `@admin` or `@guest` — setting an
 * approval mode widens what every agent may do unasked, and creating a profile writes a file the boot then layers — so
 * without them the served owner page can neither read the thread's mode, change it, nor keep the setup it just made. A
 * guest, an ordinary browser session and every other credential keep their own ceiling.
 */
const ownerOnlyOperations: ReadonlyArray<string> = ['approvals.getMode', 'approvals.setMode', 'profiles.create']

/**
 * What the owner credential `mao serve` minted gets on top of `server.expose`, or `undefined` when it gets nothing.
 *
 * The zero-config path: on a fresh home, a loopback or tailnet `mao serve` mints the owner token and the served page
 * names `@default` only, so the page cannot call `@ui`. Rather than widen `server.expose` (which is every token's
 * ceiling) or rewrite the user's config, the minted credential itself carries the owner's full grant. Deliberately
 * narrow: no minted owner token, a bind anyone else can reach, or a `server.expose` the owner set all keep today's
 * behavior, where `server.expose` is the most any credential may call.
 */
export const ownerAuthorityOf = (config: OwnerAuthorityConfig): OwnerAuthority | undefined => {
  const owner = config.server.tokens.find(token => token.token === OwnerTokens.reference)
  if (owner === undefined) return undefined
  // A public bind is reached from a network the owner did not name: the owner's full authority stays with loopback and the tailnet.
  if (!OwnerTokens.isConnectableHost(config.server.host)) return undefined
  // The built-in default is the zero-config list; an exposure list the owner set stays the ceiling for the owner too.
  if (config.server.expose.length !== 1 || config.server.expose[0] !== defaultExposure) return undefined
  return {
    participantId: owner.participant.id,
    granted: new Set([...exposureOf([defaultExposure, uiExposure, adminExposure]), ...ownerOnlyOperations]),
  }
}
