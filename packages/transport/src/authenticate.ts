import type { Participant, ScopeChain } from '@maocode/kernel'
import { Context, Effect, Layer } from 'effect'
import { Unauthenticated } from './errors.ts'

/** Who a token speaks for. The server stamps it into `CurrentInvocation`; a payload can never claim another identity. */
export interface Authenticated {
  readonly participant: Participant
  readonly scope: ScopeChain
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
