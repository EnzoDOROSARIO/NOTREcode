import type { Message } from '@notrecode/threads/contracts'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { processState } from '@notrecode/kernel/process-state'
import { RunStates, runsList, runsRecord } from '@notrecode/runs/contracts'
import { Effect, FileSystem, Option, Path } from 'effect'
import { ClaudeSessions } from './claude-session.ts'
import { ExternalReceipt, type ExternalWarmTurn, warmStep } from './external-receipt.ts'
import { ExternalThreadHistory } from './history.ts'
import { KeeperClient, type Spooled } from './keeper/client.ts'
import { SessionLines } from './session-lines.ts'
import { WarmSpool } from './warm-unposted.ts'

/** One turn on a warm session whose keeper is gone: the session, and the run and thread that settle from its spool. */
interface SpoolTurn {
  readonly home: string
  readonly keeperId: string
  readonly runId: string
  readonly threadId: string
  readonly kind: string
}

/**
 * The runs of this process that are done with a dead session's spool, by keeper. A run says so before it looks for others:
 * it stays `running` until its receipt is stored, so two runs settling together would each keep the spool for the other.
 */
const done = processState({ key: '@notrecode/agent-runtimes/session-spool#done', make: () => new Map<string, Set<string>>() })

/** The turn's start in this session, when its last warm session is this one. */
const warmOn = Effect.fn('session spool turn')(function* (turn: SpoolTurn, runId: string) {
  const kernel = yield* Kernel
  const record = yield* kernel.invoke(runsRecord, { runId })
  const entry = Option.fromNullishOr(record.entries.findLast(each => each.name === warmStep))

  return Option.filter(
    Option.flatMap(entry, each => ExternalReceipt.readWarm(each.data)),
    warm => warm.keeperId === turn.keeperId,
  )
})

/** The thread's other runs of this kind, newest activity first. */
const otherRuns = Effect.fn('session spool runs')(function* (turn: SpoolTurn) {
  const kernel = yield* Kernel
  const runs = yield* kernel.invoke(runsList, { kind: turn.kind, threadId: turn.threadId, limit: 1000 })

  return runs.filter(run => run.runId !== turn.runId)
})

/** The lines a live turn posts itself: from its start through the result that answers its messages. */
const claimOf = (options: { readonly spool: Spooled; readonly start: ExternalWarmTurn; readonly uuids: ReadonlyArray<string>; readonly settled: boolean }) => {
  const own = options.spool.lines.findLast(line => {
    const decoded = SessionLines.decode(line.text)
    return Option.isSome(decoded) && decoded.value.type === 'result' && (decoded.value.user_message_uuids ?? []).some(uuid => options.uuids.includes(uuid))
  })
  // Unanswered here: an unsettled turn still reads every line, a settled one answered from another spool of this session.
  const through = own?.seq ?? (options.settled ? options.start.after : Number.POSITIVE_INFINITY)

  return { after: options.start.after, through }
}

/** How many settled turns are looked at for lines they already posted: only the newest settled since the keeper died. */
const settledLimit = 20

/** Whether a line is posted by none of the thread's live turns: such a line is a wake's to post. */
const unclaimed = Effect.fn('session spool claims')(function* (turn: SpoolTurn, spool: Spooled, history: ReadonlyArray<Message>) {
  const runs = (yield* otherRuns(turn)).filter(run => !WarmSpool.isWakeOf(turn.keeperId, run.runId))
  const unsettled = runs.filter(run => !RunStates.isTerminal(run.state))
  const settled = runs.filter(run => run.state === 'completed').slice(0, settledLimit)
  const claims = yield* Effect.forEach([...unsettled, ...settled], run =>
    Effect.map(
      warmOn(turn, run.runId),
      Option.map(start =>
        claimOf({ spool, start, uuids: [...start.uuids, ...ExternalThreadHistory.steeredFor(history, run.runId)], settled: RunStates.isTerminal(run.state) }),
      ),
    ),
  )
  const claimed = claims.flatMap(Option.toArray)

  return (seq: number) => !claimed.some(claim => seq > claim.after && seq <= claim.through)
})

/** The runs of wakes still written down for this session, whose task end or unstored text the spool holds: each posts it from there. */
const pendingWakes = Effect.fn('session spool pending wakes')(function* (turn: SpoolTurn) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.dirname(KeeperClient.recordOf({ path, home: turn.home, runId: turn.keeperId }))
  const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const spool = yield* KeeperClient.readSpool({ home: turn.home, runId: turn.keeperId })
  if (Option.isNone(spool)) return []
  const unstored = WarmSpool.recoveredOf(spool.value).length > 0

  return names.flatMap(name => {
    const place = WarmSpool.wakePlaceOf(turn.keeperId, name)
    return Option.isSome(place) && (unstored || WarmSpool.wokenOf(spool.value, place.value.after).taskIds.length > 0)
      ? [WarmSpool.wakeRunIdOf(place.value)]
      : []
  })
})

/**
 * This turn is done with the spool of a session whose keeper is gone: removes it unless another unsettled turn of the
 * session (a live one, or a wake) still settles from it, which then removes it. A thread whose runs cannot be read keeps
 * the spool: a file left behind costs less than an answer. Under the thread's start lock, which the caller must not hold:
 * the next keeper of the session takes the same file name, and would be told it is done and lose its lines.
 */
const release = (turn: SpoolTurn) =>
  Effect.gen(function* () {
    const starting = yield* ClaudeSessions.startLock(turn.threadId)
    yield* starting.take
    if (Option.isSome(yield* KeeperClient.find({ home: turn.home, runId: turn.keeperId }))) {
      done.delete(turn.keeperId)
      return
    }
    const settled = done.get(turn.keeperId) ?? new Set<string>()
    settled.add(turn.runId)
    done.set(turn.keeperId, settled)
    const runs = yield* otherRuns(turn)
    const over = new Set(runs.filter(run => RunStates.isTerminal(run.state)).map(run => run.runId))
    const waits = (runId: string) => !over.has(runId) && !settled.has(runId)
    if ((yield* pendingWakes(turn)).some(waits)) return
    const unsettled = runs.filter(run => waits(run.runId))
    if (unsettled.some(run => WarmSpool.isWakeOf(turn.keeperId, run.runId))) return
    const needed = yield* Effect.findFirst(unsettled, run => Effect.map(warmOn(turn, run.runId), Option.isSome))
    if (Option.isSome(needed)) return
    yield* KeeperClient.finish({ home: turn.home, runId: turn.keeperId })
    done.delete(turn.keeperId)
  }).pipe(
    Effect.scoped,
    Effect.catchCause(cause => Effect.logWarning('a dead session spool was kept: its other turns could not be read', { keeperId: turn.keeperId, cause })),
  )

/** What several turns of one warm session share once its keeper is gone: the spool they each settle from. */
export const SessionSpool = { unclaimed, release } as const
