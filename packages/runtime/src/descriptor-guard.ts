import { Duration, Effect, FileSystem, Option, Path, Queue, Ref, Schema } from 'effect'

/**
 * The host's file descriptors are finite, and notrecode spends several per child: three pipes per spawn, the agent loop's
 * provider CLI, a delegation's children, codemode's sandbox, the reference library's `git`. On 2026-11-28 a Linux serve
 * ran out of them mid-turn and the process died with `EMFILE`; nothing in the tree retried, because every caller treated
 * a spawn failure as final.
 *
 * This guard is the seam that turns "out of descriptors" back into waiting. `Descriptors.procGuard().hold(spawn)` runs
 * the spawn only when the host reports room for it, waits while it does not (an announcement from another release, or a
 * poll, whichever comes first), and retries an `EMFILE` that slipped through between the check and the spawn. The wait
 * runs under the `descriptors wait` span, so `runs.inspect` shows a run parking on the host instead of a crash.
 *
 * Adoption is one call site per spawn: the paths that merely read a file need nothing, since a single open cannot
 * exhaust the host. `hold` is the whole integration:
 *
 * ```ts
 * const guard = yield* Descriptors.procGuard()
 * const child = yield* guard.hold(spawner.spawn(ChildProcess.make(command, args)))
 * ```
 *
 * Where the platform exposes no descriptor count (macOS has no procfs, the browser has no host to ask), the guard passes
 * the spawn straight through: the crash was a Linux box, and a guard that cannot measure must never block work.
 */

/** A host that had no descriptor left for a spawn, and nothing came free within the limit. */
export class DescriptorsExhausted extends Schema.TaggedError<DescriptorsExhausted>()('DescriptorsExhausted', {
  message: Schema.String,
  hint: Schema.String,
  /** What the host last reported as free: the count the guard waited on. */
  free: Schema.Number,
  margin: Schema.Number,
}) {}

export interface DescriptorGuardOptions {
  /** What the host can still open right now, `Option.none` where it exposes no count. */
  readonly free: Effect.Effect<Option.Option<number>>
  /**
   * Descriptors that must stay free before a spawn may start, so the work the spawn itself opens (a log, a socket, the
   * child's first read) still has room. Default 64.
   */
  readonly margin?: number
  /**
   * Descriptors one hold claims while it runs, charged against what the host reports so two concurrent spawns never both
   * spend the same free descriptor. Default 8: three stdio pipes, the child's own opens and a little slack.
   */
  readonly perSpawn?: number
  /** How often a wait re-reads the host when no release is announced. Default 250 ms. */
  readonly pollMillis?: number
  /** How long one wait may last before it fails with `DescriptorsExhausted`. Default 60 s. */
  readonly waitMillis?: number
  /** How many times an `EMFILE` that slipped past the check is retried. Default 3. */
  readonly retries?: number
}

export interface DescriptorGuard {
  /** What the host reports right now: free descriptors, `Option.none` where it exposes no count. */
  readonly free: Effect.Effect<Option.Option<number>>
  /** Run `attempt` once the host has room for it, waiting instead of failing on a scarce descriptor. */
  readonly hold: <A, E, R>(attempt: Effect.Effect<A, E, R>) => Effect.Effect<A, E | DescriptorsExhausted, R>
  /** Announce that descriptors came free (a child exited, a file closed) so a waiting hold re-checks at once. */
  readonly released: (count?: number) => Effect.Effect<void>
}

/** What a failed spawn says when the OS ran out of descriptors: `EMFILE` on Linux and macOS, `ENFILE` system-wide. */
const scarce = /E(NFILE|MFILE)\b/u

const Failure = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Unknown),
  reason: Schema.optionalKey(Schema.Unknown),
})
const decodeFailure = Schema.decodeUnknownOption(Failure)

/**
 * Whether a failure means the host is out of descriptors rather than the command being wrong. `effect/process` wraps the
 * OS failure (`reason`, then its `cause`) and normalizes `_tag`, so `code` is read down the chain, never off the top.
 */
const isDescriptorsExhausted = (error: unknown): boolean => {
  let current = error
  for (let depth = 0; depth < 4; depth++) {
    const decoded = decodeFailure(current)
    if (Option.isNone(decoded)) return false
    const { code, message, cause, reason } = decoded.value
    if (code !== undefined && scarce.test(code)) return true
    if (message !== undefined && scarce.test(message)) return true
    current = cause ?? reason
    if (current === undefined) return false
  }
  return false
}

const softLimit = (limits: string): number | undefined => {
  const line = limits.split('\n').find(row => row.trimStart().startsWith('Max open files'))
  const match = line === undefined ? undefined : /Max open files\s+(\d+)\s+\d+\s+files/u.exec(line)
  return match?.[1] === undefined ? undefined : Number(match[1])
}

/**
 * What the host can still open, from procfs: the soft `Max open files` limit minus the descriptors this process holds
 * (`/proc/self/fd`). `Option.none` with no procfs — macOS, the browser — or when either read fails, so a guard on such a
 * host waits for nothing. `root` is the procfs directory to read, overridable so a test can point it at real files.
 */
const procFree = (options: { readonly root?: string } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = options.root ?? '/proc/self'
    const limits = yield* fs.readFileString(path.join(root, 'limits')).pipe(Effect.option)
    const limit = Option.flatMap(limits, text => Option.fromUndefinedOr(softLimit(text)))
    if (Option.isNone(limit)) return Option.none<number>()
    const open = yield* fs.readDirectory(path.join(root, 'fd')).pipe(Effect.option)

    if (Option.isNone(open)) return Option.none<number>()
    return Option.some(limit.value - open.value.length)
  })

/**
 * The descriptor guard over any descriptor source. One guard per process is enough (build it once and pass it to the
 * spawn paths); each guard keeps its own reservation count, so two guards on one host each see the same free count and
 * together over-claim.
 */
const descriptorGuard = Effect.fn('descriptors guard')(function* (options: DescriptorGuardOptions) {
  const { free } = options
  const margin = Math.max(0, options.margin ?? 64)
  const perSpawn = Math.max(1, options.perSpawn ?? 8)
  const poll = Duration.millis(Math.max(1, options.pollMillis ?? 250))
  const waitMillis = Math.max(1, options.waitMillis ?? 60_000)
  const retries = Math.max(0, options.retries ?? 3)
  const releases = yield* Queue.unbounded<void>()
  const reserved = yield* Ref.make(0)

  /** What this guard's own holds claimed, taken off what the host reports. */
  const room = Effect.flatMap(free, reported => Ref.get(reserved).pipe(Effect.map(claimed => Option.map(reported, available => available - claimed))))

  const exhausted = (reported: Option.Option<number>) =>
    new DescriptorsExhausted({
      message: `the host is out of file descriptors: no room below the margin of ${margin} came free in ${waitMillis} ms`,
      hint: 'Close what is holding descriptors (a stuck child process, an open browser or a dev server), or raise the limit (`ulimit -n 4096`) and retry. Nothing was lost: the spawn did not start.',
      free: Option.getOrElse(reported, () => 0),
      margin,
    })

  /**
   * Waits while the host reports less room than a spawn needs. Every round waits for a release announcement or one poll,
   * so a freed descriptor restarts the work at once while a stuck host is noticed anyway.
   */
  const waitForRoom = Effect.gen(function* () {
    const start = yield* room
    if (Option.isNone(start) || start.value >= margin) return
    yield* Effect.gen(function* () {
      let available = start.value
      while (available < margin) {
        yield* Effect.raceFirst(Queue.take(releases), Effect.sleep(poll))
        const next = yield* room
        if (Option.isNone(next)) return
        available = next.value
      }
    }).pipe(Effect.withSpan('descriptors wait', { attributes: { 'descriptors.free': start.value, 'descriptors.margin': margin } }))
  })

  const waitOrGiveUp = waitForRoom.pipe(
    Effect.timeoutOption(waitMillis),
    Effect.flatMap(waited => (Option.isSome(waited) ? Effect.void : Effect.flatMap(room, exhausted))),
  )

  /** Runs `attempt` while claiming its descriptors, and announces the release on the way out — success or failure. */
  const claiming = <A, E, R>(attempt: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Ref.update(reserved, claimed => claimed + perSpawn),
      () => attempt,
      () => Ref.update(reserved, claimed => claimed - perSpawn).pipe(Effect.andThen(Queue.offer(releases, undefined)), Effect.asVoid),
    )

  const holdOnce = <A, E, R>(attempt: Effect.Effect<A, E, R>, left: number): Effect.Effect<A, E | DescriptorsExhausted, R> =>
    waitOrGiveUp.pipe(
      Effect.andThen(claiming(attempt)),
      Effect.catchIf(isDescriptorsExhausted, () => (left === 0 ? Effect.flatMap(room, exhausted) : holdOnce(attempt, left - 1))),
    )

  return {
    free,
    hold: <A, E, R>(attempt: Effect.Effect<A, E, R>) => holdOnce(attempt, retries),
    released: (count = 1) =>
      Effect.forEach(
        Array.from({ length: Math.max(1, count) }, () => Queue.offer(releases, undefined)),
        Effect.asVoid,
        {
          discard: true,
        },
      ),
  }
})

/**
 * The guard over this host's procfs: the default a spawn path builds. `root` is overridable so a test can point the read
 * at real files instead of `/proc/self`.
 */
const procDescriptorGuard = (options: { readonly root?: string } & Omit<DescriptorGuardOptions, 'free'> = {}) =>
  procFree(options.root === undefined ? {} : { root: options.root }).pipe(Effect.flatMap(free => descriptorGuard({ ...options, free: Effect.succeed(free) })))

/**
 * The host's descriptor budget and the guard that holds a spawn until there is room for it. One guard per process is
 * enough; build it once and hand it to the spawn paths.
 */
export class Descriptors {
  /** Whether a failure means the host is out of descriptors rather than the command being wrong. */
  static readonly exhausted = isDescriptorsExhausted
  /** What the host can still open, `Option.none` where it exposes no count. */
  static readonly free = procFree
  /** The guard over any descriptor source (`free`). */
  static readonly guard = descriptorGuard
  /** The guard over this host's procfs: what a spawn path on Linux builds. */
  static readonly procGuard = procDescriptorGuard
}
