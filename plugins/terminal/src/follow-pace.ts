import { Effect, Option, Queue } from 'effect'

/** How long after the last output or key a terminal still counts as in use. Longer than one check, so each burst gets one. */
const quietAfterMs = 3_000

/** How often a follow asks what the shell runs and whether it still lives: while in use, and once quiet. */
const activeCheckMs = 1_000
const idleCheckMs = 5_000

/**
 * How often a follow looks at its terminal. One in use is read every few milliseconds, so a key's echo feels immediate; a
 * quiet one, which is what most open panels are, is read a few times a second and starts a `ps` every few seconds.
 */
export class FollowPace {
  readonly #options: { readonly activePollMs: number; readonly idlePollMs: number }

  constructor(options: { readonly activePollMs: number; readonly idlePollMs: number }) {
    this.#options = options
  }

  /** The wait before the next read of the log, `quietMs` after the last output or key. */
  readonly pollMs = (quietMs: number): number =>
    quietMs < quietAfterMs ? this.#options.activePollMs : Math.max(this.#options.activePollMs, this.#options.idlePollMs)

  /** The time between two reads of the process table, and between two reads of the terminal's record. */
  readonly checkMs = (quietMs: number): number => (quietMs < quietAfterMs ? activeCheckMs : idleCheckMs)
}

/** The follows of each terminal, so typing into one ends their long waits: its echo is due now. */
export class FollowWakes {
  readonly #follows = new Map<string, Set<Queue.Queue<void>>>()

  /** Listens for `name` until the scope closes. `within` waits `ms` at most and says whether a wake ended it. */
  readonly register = (name: string) =>
    Effect.map(
      Effect.acquireRelease(
        Effect.tap(Queue.sliding<void>(1), queue =>
          Effect.sync(() => {
            this.#follows.set(name, (this.#follows.get(name) ?? new Set()).add(queue))
          }),
        ),
        queue =>
          Effect.sync(() => {
            const follows = this.#follows.get(name)
            follows?.delete(queue)
            if (follows?.size === 0) this.#follows.delete(name)
          }),
      ),
      queue => ({ within: (ms: number) => Effect.map(Effect.timeoutOption(Queue.take(queue), ms), Option.isSome) }),
    )

  readonly wake = (name: string) => Effect.forEach([...(this.#follows.get(name) ?? [])], queue => Queue.offer(queue, undefined), { discard: true })
}
