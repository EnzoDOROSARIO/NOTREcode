import { Kernel } from '@maocode/kernel'
import { Clock, Duration, Effect, Ref, Schema } from 'effect'
import { type ElsewhereCacheRow, ElsewhereCacheRow as CachedRow, type ElsewhereProbe } from './contracts.ts'

/** One `runs.list` answer, in the field a check reads: the state of each run the owner listed. */
const ListedRun = Schema.Struct({ state: Schema.String })

/**
 * The one input a check sends: the active states of one thread's runs, and one row of them. Fixed here rather than taken
 * from a caller, so a check can never ask a peer for more than "is anything running on this thread".
 */
const activeRunsInput = { states: ['queued', 'running', 'waitingApproval', 'waiting'], limit: 1 } as const

/** States a run is settled in: a listing with nothing else in it means the thread is idle. */
const settled = new Set(['completed', 'failed', 'cancelled'])

/** The budgets a check runs on, each overridable so a composition or a test can move them. The defaults are the contract. */
export interface ElsewhereProbeBudgets {
  /** Peer calls in flight at once. Default 4. */
  readonly concurrency?: number
  /** How long one peer may take to answer. Default 2 seconds. */
  readonly perPeer?: Duration.Input
  /** How long the whole check may take. Default 5 seconds. */
  readonly total?: Duration.Input
}

const refusedHint = 'the peer refused this installation’s grant on this thread: `mao sharing list` names what it still holds'
const unreachableHint = 'the peer did not answer: check it is running `mao serve` and reachable from here'
const pendingHint = 'the check stopped before this peer answered: run Check now again'
const unsignableHint =
  'this installation cannot sign a peer call: the federation plugin is not loaded here, so shares it cached cannot be checked (`mao plugins list`)'

/** The place id a held share answers under, the same one `elsewherePlaces` builds. */
const placeId = (row: ElsewhereCacheRow) => `shared:${row.owner}:${row.resource}`

/**
 * One peer's answer about one thread. The call goes through `peers.call`, so it is signed as the calling participant with
 * the capability it holds there and the peer's own guards decide; nothing here borrows a credential. A refusal, a host
 * that did not answer, a peer read this installation cannot make and a check the shared deadline cut short are four
 * different answers, and none of them is `idle`.
 */
const checkOne = (row: ElsewhereCacheRow, budget: number, cutShort: boolean): Effect.Effect<ElsewhereProbe, never, Kernel> =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const answer = yield* kernel
      .invokeEncoded('peers.call', {
        resource: row.resource,
        operation: 'peers.thread.read',
        input: { thread: row.resource, operation: 'runs.list', input: activeRunsInput },
      })
      .pipe(
        Effect.flatMap(output => Schema.decodeUnknownEffect(Schema.Array(ListedRun))(output)),
        Effect.result,
        Effect.timeoutOption(budget),
      )
    if (answer._tag === 'Some') {
      if (answer.value._tag === 'Failure') {
        const failure = answer.value.failure
        if (failure._tag === 'OperationDenied') return { state: 'refused', hint: refusedHint }
        // `ResolutionError` is this installation's own gap: `peers.call` is not served here at all.
        if (failure._tag === 'ResolutionError') return { state: 'unknown', hint: unsignableHint }
        return { state: 'unreachable', hint: unreachableHint }
      }
      const live = answer.value.success.some(run => !settled.has(run.state))
      return { state: live ? 'running' : 'idle' }
    }
    // Out of time: the whole check's deadline is not the peer's fault, and a peer that never answered is not idle either.
    return cutShort ? { state: 'pending', hint: pendingHint } : { state: 'unreachable', hint: unreachableHint }
  })

/** A duration input in whole milliseconds, never below one: `Math.min` on it must still leave a call time to answer. */
const millisOf = (input: Duration.Input) => Math.max(1, Math.round(Duration.toMillis(input)))

/**
 * Checks the shares this installation holds, one bounded ask per share: `peers.call` to the owner's
 * `peers.thread.read`, with a fixed `runs.list` and never this installation's own `runs.list` (whose around contribution
 * redirects to a host). Only rows the federation cache answers for the calling participant are asked, so nothing here
 * discovers a host or reaches beyond a grant.
 *
 * Bounded: at most `concurrency` peers at once, `perPeer` for one, `total` for the whole check. Whatever answered before
 * the deadline keeps its result; every share the deadline cut short answers `pending`, never `idle`.
 */
export const elsewhereShareProbe = (
  budgets: ElsewhereProbeBudgets = {},
): Effect.Effect<
  {
    /** What the check found about each held share, keyed by the `elsewherePlaces` row id the report gives it. */
    readonly probes: Readonly<Record<string, ElsewhereProbe>>
    /** The shares with an active run, as the report's `runs` rows: when the owner last answered for the thread. */
    readonly running: ReadonlyArray<{ readonly owner: string; readonly threadId: string; readonly title: string; readonly updatedAt: number }>
  },
  never,
  Kernel
> =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    // The cache read answers with what this installation already holds; either it answers or the check has nothing to ask.
    const rows = yield* kernel.invokeEncoded('federation.remoteThreads.cached', {}).pipe(
      Effect.flatMap(output => Schema.decodeUnknownEffect(Schema.Array(CachedRow))(output)),
      Effect.orElseSucceed((): ReadonlyArray<ElsewhereCacheRow> => []),
    )
    // A feed row is a teammate's listing, not a grant this installation holds: only held shares are asked.
    const shares = rows.filter(row => row.team === null)
    if (shares.length === 0) return { probes: {}, running: [] }

    const perPeer = millisOf(budgets.perPeer ?? '2 seconds')
    const deadline = (yield* Clock.currentTimeMillis) + millisOf(budgets.total ?? '5 seconds')
    const answered = yield* Ref.make<Readonly<Record<string, ElsewhereProbe>>>({})
    yield* Effect.all(
      shares.map(row =>
        Effect.gen(function* () {
          // Every probe shares one deadline: what is left decides whether a timeout is the peer's or the check's.
          const remaining = deadline - (yield* Clock.currentTimeMillis)
          if (remaining <= 0) return yield* Effect.void
          const budget = Math.min(perPeer, remaining)
          const probe = yield* checkOne(row, budget, budget < perPeer)
          yield* Ref.update(answered, seen => ({ ...seen, [row.resource]: probe }))
        }),
      ),
      { concurrency: budgets.concurrency ?? 4 },
    )

    const seen = yield* Ref.get(answered)
    const probes: Record<string, ElsewhereProbe> = {}
    for (const row of shares) probes[placeId(row)] = seen[row.resource] ?? { state: 'pending', hint: pendingHint }
    return {
      probes,
      running: shares
        .filter(row => seen[row.resource]?.state === 'running')
        .map(row => ({ owner: row.owner, threadId: row.resource, title: row.title, updatedAt: row.fetchedAt })),
    }
  })
