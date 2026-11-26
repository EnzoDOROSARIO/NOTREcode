import type { Participant, ScopeChain } from '@maocode/kernel'
import { Context, Effect, Layer } from 'effect'
import { Unauthenticated } from './errors.ts'

/** Who a token speaks for. The server stamps it into `CurrentInvocation`; a payload can never claim another identity. */
export interface Authenticated {
  readonly participant: Participant
  readonly scope: ScopeChain
  /**
   * The operation ids this caller may use, when the server's exposure is per caller (a paired device, a scoped token).
   * The transport passes it as the kernel's `CallerGrant`, so an operation that spends the owner's resources can refuse
   * a caller granted the operation but not what it starts. Absent means no restriction beyond the exposure itself.
   */
  readonly granted?: ReadonlySet<string>
  /**
   * Run again before every call on the connection this token opened. A credential revoked or expired after `Hello` is
   * then refused on its very next call, whatever operation it names. Absent: the token is checked once, at `Hello`.
   */
  readonly recheck?: Effect.Effect<void, Unauthenticated>
}

/** Maps a bearer token to a participant and its scope. Replace the layer to plug in sessions, API keys or signed tokens. */
export class Authenticate extends Context.Service<Authenticate, { readonly authenticate: (token: string) => Effect.Effect<Authenticated, Unauthenticated> }>()(
  'maocode/transport/Authenticate',
) {}

/** A fixed token table, for tests and single-user local installations. */
export const layerStaticTokens = (tokens: ReadonlyMap<string, Authenticated>) =>
  Layer.succeed(Authenticate, {
    authenticate: token => {
      const found = tokens.get(token)
      return found ? Effect.succeed(found) : Effect.fail(new Unauthenticated({ reason: 'unknown token; check the token the client connects with' }))
    },
  })
