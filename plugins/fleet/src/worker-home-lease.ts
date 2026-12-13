import { Host } from '@notrecode/host'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * One worker home is served by one process at a time. A home is not inert: `notre worker join` writes `worker.pid` in it
 * and serves blobs and materialized snapshots out of it, while `notre worker cache clear` deletes `blobs/` and `runs/`. Two
 * owners that both believe they hold it lose work — a second join overwrote the pid of a worker that was still serving,
 * and a clear that started during a launch deleted the blobs a shard was reading (G26, M13).
 *
 * The fence is an atomically created directory under the canonical home: `mkdir` is the one operation the file system
 * makes exclusive, so two processes that name the home differently — through a symlinked parent, a `..` segment — still
 * meet on one directory once both resolve the real path. The winner writes its nonce, its pid and its role, and releases
 * only a record whose nonce is its own.
 *
 * A record that cannot be read, or names a pid this account may still signal, is not an invitation to take over: it parks
 * with the file to inspect and the directory to remove. That is deliberate for `cache clear`, the destructive side,
 * because a crashed daemon's children may still be reading the blobs it left. A join is the one caller allowed to resume a
 * home whose recorded owner is provably gone — VISION §11.31 requires a rebooted machine to come back with no person, and
 * a join only writes its own pid and serves, never deleting what the dead owner left. It refuses when ownership cannot be
 * proven: an unreadable or malformed record always parks.
 */
export class WorkerHomeLeaseError extends Schema.TaggedError<WorkerHomeLeaseError>()('WorkerHomeLeaseError', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The lease directory an operator removes after inspecting it offline. */
const leaseDirectoryName = 'worker-home.lease'
/** The record that names its owner: the nonce this process writes and the pid a person checks against `ps`. */
const ownerFileName = 'owner.json'
/** A record is a few lines: one that does not fit is not one this build wrote. */
const maxRecordBytes = 4_096

const field = (limit: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(limit))

/**
 * The lease's owner record. `role` says which operation took the home, so a person reading it offline knows whether the
 * process was serving work or deleting caches; `nonce` is what lets a releaser remove its own marker and nothing else.
 */
const LeaseOwnerRecord = Schema.Struct({
  version: Schema.Literal(1),
  nonce: field(128),
  pid: Schema.Int,
  role: Schema.Literals(['join', 'cache-clear']),
  /** When the lease was taken, as ISO time: the one fact an operator needs to tell a live process from a leftover. */
  acquiredAt: field(64),
})

const LeaseOwnerJson = Schema.fromJsonString(LeaseOwnerRecord)
const encodeOwner = Schema.encodeSync(LeaseOwnerJson)
const decodeOwner = Schema.decodeUnknownOption(LeaseOwnerJson)

type LeaseOwner = typeof LeaseOwnerRecord.Type

/** A held home: the canonical path it was taken on, the nonce that proves this acquisition owns it, and its release. */
interface HeldWorkerHome {
  readonly home: string
  readonly nonce: string
  /** Removes the marker this acquisition wrote, and no other: a lease another process now holds is left where it is. */
  readonly release: Effect.Effect<void>
}

const leaseDirectory = (path: Path.Path, home: string) => path.join(home, leaseDirectoryName)
const ownerFile = (path: Path.Path, home: string) => path.join(leaseDirectory(path, home), ownerFileName)

/** Whether `pid` exists and this user may signal it. An answer this platform cannot give is a defect, never "dead". */
const processRuns = Effect.fn('fleet worker home lease probe')(function* (pid: number) {
  const host = yield* Host
  return yield* host.isAlive(pid)
})

const readOwner = Effect.fn('fleet worker home lease read owner')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const read = yield* fs.readFileString(file).pipe(
    Effect.match({
      onSuccess: (text: string) => ({ _tag: 'Text' as const, text }),
      onFailure: (error: { readonly reason: { readonly _tag: string } }) => ({ _tag: 'Failed' as const, reason: error.reason._tag }),
    }),
  )

  if (read._tag === 'Failed') return Option.none<LeaseOwner>()
  if (read.text.length > maxRecordBytes) return Option.none<LeaseOwner>()
  return decodeOwner(read.text)
})

/** Writes the owner record through a temporary file and a rename, so a crash never leaves half a record to parse. */
const writeOwner = Effect.fn('fleet worker home lease write owner')(function* (input: {
  readonly file: string
  readonly owner: LeaseOwner
  readonly temporary: string
}) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.writeFileString(input.temporary, encodeOwner(input.owner), { mode: 0o600 })
  yield* fs.rename(input.temporary, input.file).pipe(Effect.tapError(() => fs.remove(input.temporary, { force: true }).pipe(Effect.ignore)))
})

/**
 * A pid marker left in the home, as an operator left it: the `worker.pid` a daemon writes, and what a worker built before
 * the lease wrote. `Absent` and `Unreadable` are different answers — the first means nothing holds the home, the second
 * means nothing here may decide.
 */
type WorkerPidMarker =
  | { readonly _tag: 'Absent' }
  | { readonly _tag: 'Recorded'; readonly pid: number; readonly running: boolean }
  | { readonly _tag: 'Malformed'; readonly text: string }
  | { readonly _tag: 'Unreadable'; readonly reason: string }

const readWorkerPidMarker = Effect.fn('fleet worker home pid marker')(function* (pidFile: string) {
  const fs = yield* FileSystem.FileSystem
  const there = yield* fs.exists(pidFile).pipe(
    Effect.match({
      onSuccess: (present: boolean) => ({ _tag: 'Known' as const, present }),
      onFailure: () => ({ _tag: 'Unknown' as const }),
    }),
  )
  if (there._tag === 'Unknown') return { _tag: 'Unreadable', reason: 'this account cannot ask whether the file is there' } satisfies WorkerPidMarker
  if (!there.present) return { _tag: 'Absent' } satisfies WorkerPidMarker
  const read = yield* fs.readFileString(pidFile).pipe(
    Effect.match({
      onSuccess: (text: string) => ({ _tag: 'Text' as const, text }),
      onFailure: (error: { readonly reason: { readonly _tag: string } }) => ({ _tag: 'Failed' as const, reason: error.reason._tag }),
    }),
  )

  if (read._tag === 'Failed') return { _tag: 'Unreadable', reason: read.reason } satisfies WorkerPidMarker
  const text = read.text.trim()
  if (!/^[1-9][0-9]*$/.test(text)) return { _tag: 'Malformed', text: text.slice(0, 80) } satisfies WorkerPidMarker
  const pid = Number.parseInt(text, 10)
  return { _tag: 'Recorded', pid, running: yield* processRuns(pid) } satisfies WorkerPidMarker
})

/** The lease one worker home is held under, and the cache roots a clear may delete from it. */
export class WorkerHomeLease {
  /**
   * The home a lease is taken on: its real path, where two names of one directory meet. The home must already exist,
   * which is why `notre worker join` creates it first and a clear handles an absent home without leasing anything.
   */
  static readonly canonicalHome = Effect.fn('fleet worker home canonical')(function* (home: string) {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.realPath(home)
  })

  /**
   * Takes the home's lease, or refuses with the step that frees it. A `join` may resume a home whose recorded owner is
   * provably gone (a reboot, a `kill -9`); a `cache-clear` never does, because deleting the blobs a crashed worker's
   * children are reading is the loss this fence exists to prevent.
   */
  static readonly acquire = Effect.fn('fleet worker home lease acquire')(function* (input: {
    readonly home: string
    /**
     * `join` may take over a lease whose owner is provably gone, `cache-clear` may not. The role is also what the owner
     * record keeps, so the offline inspection says whether the process was serving or deleting.
     */
    readonly role: 'join' | 'cache-clear'
    /** What a refusal names: the worker id when one is known, else the home. */
    readonly subject: string
    /** The id `notre fleet drain` takes when a refusal tells a person to stop the process; the subject when omitted. */
    readonly drainTarget?: string | undefined
  }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const home = input.home
    const directory = leaseDirectory(path, home)
    const file = ownerFile(path, home)
    const nonce = WallClock.randomId()
    const owner: LeaseOwner = { version: 1, nonce, pid: host.pid, role: input.role, acquiredAt: new Date().toISOString() }
    const temporary = path.join(directory, `${ownerFileName}.tmp-${nonce}`)
    const action = input.role === 'join' ? 'notre worker join' : 'notre worker cache clear'

    const releaseOf = (held: { readonly home: string; readonly nonce: string }): Effect.Effect<void> =>
      Effect.gen(function* () {
        const current = yield* readOwner(ownerFile(path, held.home))
        if (!Option.exists(current, found => found.nonce === held.nonce)) return
        yield* fs.remove(leaseDirectory(path, held.home), { recursive: true, force: true }).pipe(Effect.ignore)
      }).pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path))

    /** Writes this acquisition's marker and hands back what releases it. */
    const claim = () =>
      Effect.gen(function* () {
        yield* writeOwner({ file, owner, temporary }).pipe(
          Effect.mapError(
            error =>
              new WorkerHomeLeaseError({
                message: `the worker home ${home} cannot hold a lease (${error.reason._tag})`,
                hint: `Make ${home} writable by this user and run ${action} again.`,
              }),
          ),
          // A directory this acquisition created and could not fill is not a lease any process holds: remove it rather
          // than leave a home that parks every later visit behind a record that was never written.
          Effect.tapError(() => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore)),
        )

        return { home, nonce, release: releaseOf({ home, nonce }) } satisfies HeldWorkerHome
      })

    /** The refusal a lease this process does not own gets: what holds it, and how to inspect it offline. */
    const park = (found: LeaseOwner, reason: 'running' | 'gone' | 'unknown'): WorkerHomeLeaseError => {
      if (reason === 'running')
        return new WorkerHomeLeaseError({
          // A join names the lease in the line itself: what a person reading a worker log has to inspect, not only a hint
          // the log may not print. A clear keeps the line it had, so an operator's script can still match on it.
          message:
            input.role === 'join'
              ? `worker ${input.subject} is already served from this home by pid ${found.pid} (${directory})`
              : `worker ${input.subject} is running (pid ${found.pid})`,
          hint: `Stop it first (\`notre fleet drain ${input.drainTarget ?? input.subject}\`, or kill ${found.pid}), then run this again: a blob a shard is reading cannot be removed, and a home is served by one process at a time.`,
        })
      return new WorkerHomeLeaseError({
        message:
          reason === 'gone'
            ? `the worker home ${home} is leased by pid ${found.pid}, which is not running (${directory})`
            : `the worker home ${home} is leased (${directory}) and its owner record cannot be read`,
        hint: `Inspect ${file} offline, confirm that process is gone (ps -p ${found.pid}), then remove ${directory} and run ${action} again: a crashed worker's children may still be reading the blobs under this home.`,
      })
    }

    const taken = yield* fs.makeDirectory(directory).pipe(
      Effect.match({
        onSuccess: () => ({ _tag: 'Claimed' as const }),
        onFailure: error => (error.reason._tag === 'AlreadyExists' ? { _tag: 'Held' as const } : { _tag: 'Failed' as const, reason: error.reason._tag }),
      }),
    )
    if (taken._tag === 'Failed')
      return yield* Effect.fail(
        new WorkerHomeLeaseError({
          message: `the worker home ${home} cannot be leased (${taken.reason})`,
          hint: `Make ${home} writable by this user and run ${action} again.`,
        }),
      )
    if (taken._tag === 'Claimed') return yield* claim()

    const found = yield* readOwner(file)
    if (Option.isNone(found))
      return yield* Effect.fail(
        new WorkerHomeLeaseError({
          message: `the worker home ${home} is leased (${directory}) and its owner record cannot be read`,
          hint: `Inspect ${file} offline: a record that is not the one this build writes is never taken over. Confirm no process serves this home, remove ${directory}, then run ${action} again.`,
        }),
      )
    const current = found.value
    if (yield* processRuns(current.pid)) return yield* Effect.fail(park(current, 'running'))
    if (input.role === 'cache-clear') return yield* Effect.fail(park(current, 'gone'))

    // A join resumes a home whose recorded owner is provably gone. Renaming the stale directory is the compare-and-swap:
    // one process wins the rename, and the record it moved is checked before a new lease replaces it.
    const stale = `${directory}.stale-${nonce}`
    yield* fs.rename(directory, stale).pipe(
      Effect.mapError(
        () =>
          new WorkerHomeLeaseError({
            message: `the worker home ${home} changed while its lease was inspected`,
            hint: `Run ${action} again: another process took or freed the lease a moment ago.`,
          }),
      ),
    )
    const moved = yield* readOwner(path.join(stale, ownerFileName))
    if (!Option.exists(moved, candidate => candidate.nonce === current.nonce)) {
      // The rename caught a lease another process had just taken: put it back and park rather than serve one home twice.
      yield* fs.rename(stale, directory).pipe(Effect.ignore)
      return yield* Effect.fail(park(current, 'unknown'))
    }
    yield* fs.remove(stale, { recursive: true, force: true }).pipe(Effect.ignore)
    const reclaimed = yield* fs.makeDirectory(directory).pipe(
      Effect.match({
        onSuccess: () => true,
        onFailure: () => false,
      }),
    )
    if (!reclaimed)
      return yield* Effect.fail(
        new WorkerHomeLeaseError({
          message: `the worker home ${home} was taken by another process while its stale lease was resumed`,
          hint: `Run ${action} again with a different --home, or stop the process that owns this one (notre fleet workers lists it).`,
        }),
      )
    return yield* claim()
  })

  /**
   * Refuses a home whose `worker.pid` says a worker is still using it, distinguishing a marker that is absent (nothing
   * holds the home) from one that cannot be read or parsed (nothing here may decide). The transition case: a worker built
   * before the lease wrote only `worker.pid`, so a live or unreadable one has to refuse the same operations a lease does.
   */
  static readonly refusePidMarker = Effect.fn('fleet worker home pid marker refusal')(function* (input: {
    readonly pidFile: string
    readonly home: string
    readonly subject: string
    readonly action: 'join' | 'cache-clear'
    /** The id `notre fleet drain` takes when a refusal tells a person to stop the process; the subject when omitted. */
    readonly drainTarget?: string | undefined
  }) {
    const marker = yield* readWorkerPidMarker(input.pidFile)
    const command = input.action === 'join' ? 'notre worker join' : 'notre worker cache clear'
    if (marker._tag === 'Absent') return
    if (marker._tag === 'Recorded') {
      // A launcher may record the worker it started under the same name (compute-ssh's `echo $! > worker.pid`): a marker
      // naming this very process is not a second owner.
      if (!marker.running || marker.pid === (yield* Host).pid) return
      return yield* Effect.fail(
        input.action === 'cache-clear'
          ? new WorkerHomeLeaseError({
              message: `worker ${input.subject} is running (pid ${marker.pid})`,
              hint: `Stop it first (\`notre fleet drain ${input.drainTarget ?? input.subject}\`, or kill ${marker.pid}), then run this again: a blob a shard is reading cannot be removed.`,
            })
          : new WorkerHomeLeaseError({
              message: `a worker that predates this home's lease is still running from ${input.home} (pid ${marker.pid})`,
              hint: `Stop it first (kill ${marker.pid}), then run notre worker join again: two processes cannot serve one worker home.`,
            }),
      )
    }
    return yield* Effect.fail(
      new WorkerHomeLeaseError({
        message:
          marker._tag === 'Malformed'
            ? `${input.pidFile} holds a pid this build cannot read (${marker.text})`
            : `${input.pidFile} cannot be read (${marker.reason})`,
        hint: `Inspect ${input.pidFile} offline, confirm no worker from ${input.home} is running, then delete it and run ${command} again.`,
      }),
    )
  })

  /**
   * What a clear deletes, checked before a byte goes: `blobs/` and `runs/` are removed in place, so a root that is a
   * symbolic link would delete through a name this home does not own. Credentials, checkpoints and reports sit beside them
   * and are never in this list.
   */
  static readonly deletableCacheRoots = Effect.fn('fleet worker home cache roots')(function* (home: string) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const roots = [path.join(home, 'blobs'), path.join(home, 'runs')]
    for (const root of roots) {
      const info = yield* fs.lstat(root).pipe(
        Effect.match({
          onSuccess: (value: FileSystem.File.Info) => ({ _tag: 'Info' as const, type: value.type }),
          onFailure: () => ({ _tag: 'Missing' as const }),
        }),
      )
      if (info._tag === 'Info' && info.type === 'SymbolicLink')
        return yield* Effect.fail(
          new WorkerHomeLeaseError({
            message: `the cache root ${root} is a symbolic link`,
            hint: `A cache clear deletes blobs and runs in place: resolve or remove ${root} yourself once you know what it points at, then run notre worker cache clear --home ${home} --confirm again.`,
          }),
        )
    }

    return roots
  })
}
