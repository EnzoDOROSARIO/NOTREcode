import { type Effect, Schema } from 'effect'
import type {
  AdoptInput,
  AdoptResult,
  CancelInput,
  CancelResult,
  ClaimInput,
  ClaimResult,
  EnqueueInput,
  EnqueueResult,
  MarkInput,
  MarkResult,
  PushTurnInput,
  PushTurnResult,
  ReleaseTurnInput,
  ReleaseTurnResult,
  RenewInput,
  RenewResult,
  SettleInput,
  SettleResult,
  StoredEvents,
  StoreSnapshot,
} from './landing-store-model.ts'

/**
 * The shared landing store port (plans/work/shared-landing-store.md): the queue any fleet host lands through. Hosts claim
 * batches on time-limited leases and gate them in parallel; only the push is serialized, through one fenced push turn.
 * Adapters: `landing-store-local.ts` (ledger.tsv beside landq.sh) and `landing-store-http.ts` (a Durable Object, or any
 * server answering the same route).
 */
export class LandingStoreUnavailable extends Schema.TaggedError<LandingStoreUnavailable>()('LandingStoreUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

type Call<I extends Schema.Top, O extends Schema.Top> = (input: I['Type']) => Effect.Effect<O['Type'], LandingStoreUnavailable>

export interface LandingStore {
  readonly enqueue: Call<typeof EnqueueInput, typeof EnqueueResult>
  readonly claim: Call<typeof ClaimInput, typeof ClaimResult>
  readonly renew: Call<typeof RenewInput, typeof RenewResult>
  readonly pushTurn: Call<typeof PushTurnInput, typeof PushTurnResult>
  readonly settle: Call<typeof SettleInput, typeof SettleResult>
  readonly cancel: Call<typeof CancelInput, typeof CancelResult>
  readonly releaseTurn: Call<typeof ReleaseTurnInput, typeof ReleaseTurnResult>
  readonly mark: Call<typeof MarkInput, typeof MarkResult>
  readonly adopt: Call<typeof AdoptInput, typeof AdoptResult>
  /** The ledger rows after an id, oldest first, one page: how each host keeps its own copy of the ledger. */
  readonly events: (after: number) => Effect.Effect<typeof StoredEvents.Type, LandingStoreUnavailable>
  readonly snapshot: Effect.Effect<typeof StoreSnapshot.Type, LandingStoreUnavailable>
}
