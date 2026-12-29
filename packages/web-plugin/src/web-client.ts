import type { TransportClient } from '@notrecode/transport/client'
import type { Effect, Option, Scope } from 'effect'

/**
 * A plugin's part of the page's one connection: a `./web-client/<name>` export whose default builds it, listed in the
 * page's generated `web-clients.gen.ts` and built before the page connects. `wrap` takes the connected client and returns
 * the one the page reads through; `forget` empties what the part keeps on the device once the server refuses the token.
 * `readsAtOnce` names the reads a person looks at while they arrive: they leave at once, never behind the page's side
 * reads. `keptInTab` names the reads a reload mostly hears unchanged: this tab keeps their answers for its next page, which
 * asks the server whether they still hold, so never one whose answer can carry a credential. A part this browser cannot run
 * builds to none.
 */
interface WebClientPart {
  readonly wrap: (client: TransportClient) => Effect.Effect<TransportClient, never, Scope.Scope>
  readonly forget: Effect.Effect<void>
  readonly readsAtOnce?: ReadonlyArray<string>
  readonly keptInTab?: ReadonlyArray<string>
}

export type WebClientModule = Effect.Effect<Option.Option<WebClientPart>, never, Scope.Scope>
