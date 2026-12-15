/**
 * The one place wall-clock time and randomness enter notrecode. Oxlint's `no-restricted-properties` bans `Date.now`,
 * `Math.random` and `crypto.randomUUID` everywhere else (`.oxlintrc.json`, whose override names this file).
 *
 * Effect code reads the services instead: `yield* Clock.currentTimeMillis`, `yield* Random.next`, an id seeded from
 * `Random` — so `TestClock` and `Random.withSeed` steer it. This adapter is the sync boundary for code that runs
 * outside an Effect: module init, a build script, a plain record field.
 */
export class WallClock {
  /** Milliseconds since the epoch, for sync boundaries only; inside an Effect, yield `Clock.currentTimeMillis`. */
  static readonly currentTimeMillis = (): number => Date.now()

  /** A float in `[0, 1)`, for sync boundaries only; inside an Effect, yield `Random.next`. */
  static readonly randomFloat = (): number => Math.random()

  /** A random UUID v4; Effect 4.1 has no uuid generator, so this adapter owns `crypto.randomUUID`. */
  static readonly randomId = (): string => crypto.randomUUID()
}
