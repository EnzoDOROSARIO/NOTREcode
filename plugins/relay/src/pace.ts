import { Clock, Duration, Effect, Semaphore } from 'effect'

/**
 * How fast one sender may put records on the wire: `burst` at once, then `recordsPerSecond`, waiting instead of dropping.
 * The relay hub paces a connection that speaks faster than its limit instead of closing it — a 4108 on the installation's
 * socket drops every paired device and peer with it — so a sender also queues on its side, below that limit.
 */
export interface RelayPacing {
  readonly recordsPerSecond: number
  readonly burst: number
}

/** The installation's outbound relay socket: 150 records/s under a hub that allows 200/s, with 300 in a burst under its 400. */
export const defaultLinkPacing: RelayPacing = { recordsPerSecond: 150, burst: 300 }

/** Portal records on that same socket: 120 records/s, burst 240, so devices keep most of the hub's headroom. */
export const defaultPortalPacing: RelayPacing = { recordsPerSecond: 120, burst: 240 }

export interface RelayPacer {
  /** Resolves when one more record may go out: the caller then writes it. Never fails, never drops a record. */
  readonly acquire: Effect.Effect<void>
}

interface Bucket {
  tokens: number
  at: number
}

/**
 * One token bucket, shared by every record a carrier writes. Callers queue in arrival order (the lock is held across the
 * wait), so a burst goes out at once and the rest follows at the configured rate; nothing is reordered or lost.
 */
export const makeRelayPacer = Effect.fn('relay pacer')(function* (pacing: RelayPacing) {
  const lock = yield* Semaphore.make(1)
  const rate = Math.max(1, pacing.recordsPerSecond)
  const capacity = Math.max(1, pacing.burst)
  const bucket: Bucket = { tokens: capacity, at: yield* Clock.currentTimeMillis }

  const acquire: RelayPacer['acquire'] = lock.withPermit(
    Effect.gen(function* () {
      for (;;) {
        const now = yield* Clock.currentTimeMillis
        bucket.tokens = Math.min(capacity, bucket.tokens + ((now - bucket.at) / 1_000) * rate)
        bucket.at = now
        if (bucket.tokens >= 1) {
          bucket.tokens -= 1
          return
        }
        yield* Effect.sleep(Duration.millis(Math.max(1, Math.ceil(((1 - bucket.tokens) / rate) * 1_000))))
      }
    }),
  )
  return { acquire } satisfies RelayPacer
})
