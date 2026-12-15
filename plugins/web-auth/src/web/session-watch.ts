import { Duration, Effect } from 'effect'

/**
 * Why a served page's credential is not enough to enter the app (`LoginSession`'s own verdicts). The watch acts on
 * `expired` alone; a `served` answer resets its cadence and every failure backs off.
 */
export type SessionProblem = 'served' | 'expired' | 'exposure' | 'unreachable' | 'broken'

/** How long a page waits between credential checks: fast enough to sign a revoked page out within one interval. */
export const firstCheckMillis = 5_000

/** The longest a failing check waits: a page no server answers asks once a minute, never in a 5 s storm. */
export const maxCheckMillis = 60_000

/** The wait after one verdict: a served page keeps the fast cadence, a failure doubles it up to the cap. */
export const nextCheckMillis = (currentMillis: number, problem: SessionProblem): number =>
  problem === 'served' || currentMillis <= 0 ? firstCheckMillis : Math.min(currentMillis * 2, maxCheckMillis)

/**
 * The page's tab as the watch needs it. A hidden tab asks nothing at all (no timer, no call), and asks once more the
 * moment it is visible again: a background tab is not a person watching a session.
 */
export interface SessionWatchTab {
  readonly isHidden: () => boolean
  /** Resolves when the tab becomes visible: the watch is parked on it while the tab is hidden. */
  readonly whenVisible: Effect.Effect<void>
}

/**
 * Follows a served page's session: `check` runs on the connection the page already holds (never a socket of its own),
 * a hidden tab is left alone, and a check that keeps failing backs off to one a minute instead of asking every 5 s
 * forever. `expired` ends the page with `onExpired`; nothing else ever fires while the session holds.
 */
export const watchSession = Effect.fn('session watch')(function* (options: {
  readonly tab: SessionWatchTab
  readonly check: Effect.Effect<SessionProblem>
  readonly onExpired: Effect.Effect<void>
}) {
  let delayMillis = firstCheckMillis
  while (true) {
    yield* Effect.sleep(Duration.millis(delayMillis))
    if (options.tab.isHidden()) {
      yield* options.tab.whenVisible
      // Visible again: ask at once rather than after another full interval.
      delayMillis = 0
      continue
    }
    const problem = yield* options.check
    if (problem === 'expired') return yield* options.onExpired
    delayMillis = nextCheckMillis(delayMillis, problem)
  }
})

/** This browser tab: hidden means backgrounded, and the watch is parked on its next visibility change. */
const browserTab = (): SessionWatchTab => ({
  isHidden: () => document.visibilityState === 'hidden',
  whenVisible: Effect.promise(
    () =>
      new Promise<void>(resolve => {
        const listener = () => {
          if (document.visibilityState === 'hidden') return
          document.removeEventListener('visibilitychange', listener)
          resolve()
        }
        document.addEventListener('visibilitychange', listener)
      }),
  ),
})

/** The served page's watch: its own tab, loaded with the app rather than the entry chunk. Tests pass their own tab. */
export const watchHeldSession = (options: {
  readonly check: Effect.Effect<SessionProblem>
  readonly onExpired: Effect.Effect<void>
  readonly tab?: SessionWatchTab | undefined
}): Effect.Effect<void> => watchSession({ tab: options.tab ?? browserTab(), check: options.check, onExpired: options.onExpired })
