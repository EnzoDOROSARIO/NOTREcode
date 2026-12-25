import { Clock, Effect, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type Migration, transaction } from '@notrecode/storage'
import type { messagesList } from '@notrecode/threads/contracts'
import { MessagePages } from '@notrecode/threads/message-pages'
import { UsageStore } from './usage-store.ts'

/**
 * The times of a thread's turns: how long each worked, waited and ran its tools. They are read from the turn's own journal or
 * messages, which is much to read, so the times of an ended turn are kept, and a thread's sums over them. A read then opens
 * only the runs that changed since the last one, and the turns still running.
 */

export interface TurnTimes {
  readonly toolMs: number
  readonly activeMs: number
  readonly waitingMs: number
}

/** The last run a reader kept, in the order of `runs.changedSince`. */
interface ReadTo {
  readonly updatedAt: number
  readonly runId: string
}

interface KeptTurn extends ReadTo {
  readonly kind: string
  readonly createdAt: number
  /** Null while it runs, and while its messages cannot be read: it is measured again at each read. */
  readonly times: TurnTimes | null
}

/** What is kept of one thread: the place reached, the sums of its ended turns, and the turns without times. */
export interface KeptTurns {
  readonly readTo: ReadTo
  readonly ended: TurnTimes
  readonly open: ReadonlyArray<KeptTurn>
}

export interface KeepTurns {
  readonly thread: string
  readonly readTo?: ReadTo | undefined
  readonly turns: ReadonlyArray<KeptTurn>
  /** Turns whose run was deleted before they ended here. */
  readonly gone?: ReadonlyArray<string> | undefined
}

const noTimes: TurnTimes = { toolMs: 0, activeMs: 0, waitingMs: 0 }
const fromStart: ReadTo = { updatedAt: 0, runId: '' }
const nothingKept: KeptTurns = { readTo: fromStart, ended: noTimes, open: [] }

const add = (left: TurnTimes, right: TurnTimes): TurnTimes => ({
  toolMs: left.toolMs + right.toolMs,
  activeMs: left.activeMs + right.activeMs,
  waitingMs: left.waitingMs + right.waitingMs,
})
const less = (left: TurnTimes, right: TurnTimes): TurnTimes => ({
  toolMs: left.toolMs - right.toolMs,
  activeMs: left.activeMs - right.activeMs,
  waitingMs: left.waitingMs - right.waitingMs,
})

const isAfter = (left: ReadTo, right: ReadTo) => left.updatedAt > right.updatedAt || (left.updatedAt === right.updatedAt && left.runId > right.runId)

/** What to write of some turns: a turn read earlier than the one kept says nothing new, and a retried one replaces its times. */
const changesOf = (turns: ReadonlyArray<KeptTurn>, keptOf: (runId: string) => KeptTurn | undefined) => {
  const fresh = turns.filter(turn => turn.updatedAt >= (keptOf(turn.runId)?.updatedAt ?? 0))
  const added = fresh.reduce((sum, turn) => less(add(sum, turn.times ?? noTimes), keptOf(turn.runId)?.times ?? noTimes), noTimes)

  return { fresh, added }
}

const migrations: ReadonlyArray<Migration> = [
  {
    id: '022_usage_turns',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE usage_turns (
        thread TEXT NOT NULL,
        run_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        ended INTEGER NOT NULL,
        tool_ms INTEGER NOT NULL,
        active_ms INTEGER NOT NULL,
        waiting_ms INTEGER NOT NULL,
        PRIMARY KEY (thread, run_id)
      ) WITHOUT ROWID`
      yield* sql`CREATE INDEX usage_turns_open ON usage_turns (thread) WHERE ended = 0`
      yield* sql`CREATE TABLE usage_turn_totals (
        thread TEXT NOT NULL PRIMARY KEY,
        read_at INTEGER NOT NULL,
        read_run TEXT NOT NULL,
        tool_ms INTEGER NOT NULL,
        active_ms INTEGER NOT NULL,
        waiting_ms INTEGER NOT NULL
      ) WITHOUT ROWID`
    }),
  },
]

const TurnRow = Schema.Struct({
  runId: Schema.String,
  kind: Schema.String,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  ended: Schema.Number,
  toolMs: Schema.Number,
  activeMs: Schema.Number,
  waitingMs: Schema.Number,
})
const decodeTurnRows = Schema.decodeUnknownEffect(Schema.Array(TurnRow))
const turnColumns = `run_id AS "runId", kind, created_at AS "createdAt", updated_at AS "updatedAt", ended,
  tool_ms AS "toolMs", active_ms AS "activeMs", waiting_ms AS "waitingMs"`
const turnOf = ({ ended, toolMs, activeMs, waitingMs, ...turn }: typeof TurnRow.Type): KeptTurn => ({
  ...turn,
  times: ended === 1 ? { toolMs, activeMs, waitingMs } : null,
})

const sqlTurns = Effect.fnUntraced(function* (thread: string) {
  const sql = yield* SqlClient.SqlClient
  const [kept] = yield* sql<ReadTo & TurnTimes>`SELECT read_at AS "updatedAt", read_run AS "runId",
    tool_ms AS "toolMs", active_ms AS "activeMs", waiting_ms AS "waitingMs" FROM usage_turn_totals WHERE thread = ${thread}`
  if (kept === undefined) return nothingKept
  const open = yield* sql`SELECT ${sql.literal(turnColumns)} FROM usage_turns WHERE thread = ${thread} AND ended = 0`.pipe(Effect.flatMap(decodeTurnRows))
  const { updatedAt, runId, ...ended } = kept

  return { readTo: { updatedAt, runId }, ended, open: open.map(turnOf) }
})

const sqlKeep = Effect.fnUntraced(function* ({ thread, readTo = fromStart, turns, gone = [] }: KeepTurns) {
  const sql = yield* SqlClient.SqlClient
  // Write first: the transaction holds the lock before it reads what is kept.
  yield* sql`INSERT INTO usage_turn_totals (thread, read_at, read_run, tool_ms, active_ms, waiting_ms)
    VALUES (${thread}, ${readTo.updatedAt}, ${readTo.runId}, 0, 0, 0)
    ON CONFLICT (thread) DO UPDATE SET read_at = excluded.read_at, read_run = excluded.read_run
    WHERE (excluded.read_at, excluded.read_run) > (read_at, read_run)`
  if (gone.length > 0) yield* sql`DELETE FROM usage_turns WHERE thread = ${thread} AND ended = 0 AND run_id IN ${sql.in(gone)}`
  if (turns.length === 0) return
  const rows = yield* sql`SELECT ${sql.literal(turnColumns)} FROM usage_turns
    WHERE thread = ${thread} AND run_id IN ${sql.in(turns.map(turn => turn.runId))}`.pipe(Effect.flatMap(decodeTurnRows))
  const kept = new Map(rows.map(row => [row.runId, turnOf(row)]))
  const { fresh, added } = changesOf(turns, runId => kept.get(runId))
  if (fresh.length === 0) return
  const tuples = fresh.map(turn => {
    const times = turn.times ?? noTimes
    return sql`(${thread}, ${turn.runId}, ${turn.kind}, ${turn.createdAt}, ${turn.updatedAt}, ${turn.times === null ? 0 : 1},
      ${times.toolMs}, ${times.activeMs}, ${times.waitingMs})`
  })
  yield* sql`INSERT OR REPLACE INTO usage_turns (thread, run_id, kind, created_at, updated_at, ended, tool_ms, active_ms, waiting_ms) VALUES ${sql.csv(tuples)}`
  yield* sql`UPDATE usage_turn_totals SET tool_ms = tool_ms + ${added.toolMs}, active_ms = active_ms + ${added.activeMs},
    waiting_ms = waiting_ms + ${added.waitingMs} WHERE thread = ${thread}`
}, transaction)

/** The same in one process's memory. */
const inMemory = () => {
  const threads = new Map<string, { readonly readTo: ReadTo; readonly ended: TurnTimes; readonly turns: ReadonlyMap<string, KeptTurn> }>()

  return {
    turns: (thread: string): KeptTurns => {
      const kept = threads.get(thread)
      return kept === undefined ? nothingKept : { ...kept, open: [...kept.turns.values()].filter(turn => turn.times === null) }
    },
    keep: ({ thread, readTo = fromStart, turns, gone = [] }: KeepTurns) => {
      const before = threads.get(thread) ?? { readTo: fromStart, ended: noTimes, turns: new Map<string, KeptTurn>() }
      const { fresh, added } = changesOf(turns, runId => before.turns.get(runId))
      const dropped = new Set(gone.filter(runId => before.turns.get(runId)?.times === null))
      const kept = [...before.turns].filter(([runId]) => !dropped.has(runId))
      threads.set(thread, {
        readTo: isAfter(readTo, before.readTo) ? readTo : before.readTo,
        ended: add(before.ended, added),
        turns: new Map([...kept, ...fresh.map(turn => [turn.runId, turn] as const)]),
      })
    },
  }
}

/** An external CLI turn (`agent.external.<id>`), not the background wait its runtime parks beside it. */
const isExternalTurn = (kind: string) => kind.startsWith('agent.external.') && !kind.endsWith('.background')
const isTurn = (run: { readonly kind: string }) => run.kind === 'agent.turn' || isExternalTurn(run.kind)

/** How many runs one step reads and keeps: a first read of a long thread that is stopped goes on from there. */
const runsPerStep = 25
/** A page of one CLI turn's messages: its tool results can be long. */
const messagesPerStep = 25
/** A run changed this recently is read again: another may still be written with the same time and a smaller id. */
const settledAfterMs = 2_000

const decodeChangedRuns = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ runId: Schema.String, kind: Schema.String, ended: Schema.Boolean, createdAt: Schema.Number, updatedAt: Schema.Number })),
)

/** `runs.timeline`'s entries and its waiting split, only what a tool call's span and the turn times need. */
const decodeTimeline = Schema.decodeUnknownEffect(
  Schema.Struct({
    activeMs: Schema.Number,
    waitingMs: Schema.Number,
    entries: Schema.Array(Schema.Struct({ kind: Schema.String, name: Schema.String, durationMillis: Schema.NullOr(Schema.Number) })),
  }),
)

/** The agent loop's tool step in the journal: `step:<n>:tool:<i>:<operation>`, and its approved retry. */
const toolStep = /^step:\d+:tool:\d+(?::|$)/

/** `messages.list` pages (text view), only what a tool call's span needs: when each was posted, and its call ids. */
const decodeMessagePage = Schema.decodeUnknownEffect(
  Schema.Struct({
    messages: Schema.Array(
      Schema.Struct({
        at: Schema.Number,
        parts: Schema.Array(Schema.Struct({ _tag: Schema.String, callId: Schema.optionalKey(Schema.String) })),
      }),
    ),
    next: Schema.NullOr(Schema.Number),
  }),
)

const isRunNotFound = Schema.is(Schema.Struct({ _tag: Schema.Literal('OperationFailed'), error: Schema.Struct({ _tag: Schema.Literal('RunNotFound') }) }))

/** A turn of the agent loop, from its journal. Null when its run was deleted meanwhile. */
const journaledTimes = Effect.fnUntraced(function* (runId: string) {
  const kernel = yield* Kernel
  return yield* kernel.invokeEncoded('runs.timeline', { runId }).pipe(
    Effect.flatMap(decodeTimeline),
    Effect.map(({ activeMs, waitingMs, entries }): TurnTimes | null => ({
      toolMs: entries.reduce((sum, entry) => (entry.kind === 'activity' && toolStep.test(entry.name) ? sum + (entry.durationMillis ?? 0) : sum), 0),
      activeMs,
      waitingMs,
    })),
    Effect.catch(error => (isRunNotFound(error) ? Effect.succeed(null) : Effect.fail(error))),
  )
})

/**
 * Tool time of an external CLI turn: its CLI journals no tool step, but posts each call and its result as messages under
 * the turn's run id, so a call lasted from the message carrying it to the one carrying its result (owner 2026-12-11:
 * Thread statistics showed no Tool time on a thread of Claude Code turns). Null when the messages cannot be read.
 */
const postedToolMs = Effect.fnUntraced(function* (thread: string, runId: string) {
  const kernel = yield* Kernel
  const read = (input: typeof messagesList.input.Type) => kernel.invokeEncoded('messages.list', input).pipe(Effect.flatMap(decodeMessagePage))
  const calls = new Map<string, number>()
  let total = 0
  // The run id is indexed: the thread's other messages are never read.
  const query = { thread, view: 'text', correlationId: runId, limit: messagesPerStep } as const

  return yield* MessagePages.each(read, { query, why: 'the tool calls of one turn' }).pipe(
    Stream.runForEach(page => {
      for (const message of page.messages)
        for (const part of message.parts) {
          if (part.callId === undefined) continue
          if (part._tag === 'ToolCall') calls.set(part.callId, message.at)
          const started = part._tag === 'ToolResult' ? calls.get(part.callId) : undefined
          if (started !== undefined && message.at >= started) total += message.at - started
        }
      return Effect.yieldNow
    }),
    Effect.map((): number | null => total),
    Effect.orElseSucceed(() => null),
  )
})

/** One turn's times now, and whether they may be kept once it ended. Null when its run was deleted. */
const measure = Effect.fnUntraced(function* (thread: string, run: Omit<KeptTurn, 'times'>) {
  // Each turn is a step of its own: the server answers others between two.
  yield* Effect.yieldNow
  if (!isExternalTurn(run.kind)) {
    const times = yield* journaledTimes(run.runId)
    return times === null ? null : { times, whole: true }
  }
  const toolMs = yield* postedToolMs(thread, run.runId)

  // A CLI journals no waits, so its wall time counts as active.
  return { times: { toolMs: toolMs ?? 0, activeMs: Math.max(0, run.updatedAt - run.createdAt), waitingMs: 0 }, whole: toolMs !== null }
})

/** The times of all the thread's turns: the kept sums, once the runs that changed since are read, and the turns still open. */
const ofThread = Effect.fn('usage turn times')(function* (thread: string) {
  const kernel = yield* Kernel
  const store = yield* UsageStore
  const measured = new Map<string, TurnTimes>()
  let after = (yield* store.turns(thread)).readTo
  let read = 0
  let more = true
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each page starts where the one before it ended
  while (more) {
    const settled = (yield* Clock.currentTimeMillis) - settledAfterMs
    const runs = yield* kernel.invokeEncoded('runs.changedSince', { threadId: thread, after, limit: runsPerStep }).pipe(Effect.flatMap(decodeChangedRuns))
    const turns: Array<KeptTurn> = []
    const gone: Array<string> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one turn at a time, so the server answers others between two
    for (const { ended, ...run } of runs.filter(isTurn)) {
      const found = yield* measure(thread, run)
      if (found === null) {
        gone.push(run.runId)
        continue
      }
      measured.set(run.runId, found.times)
      turns.push({ ...run, times: ended && found.whole ? found.times : null })
    }
    const readTo = runs.findLast(run => run.updatedAt <= settled)
    if (runs.length > 0) yield* store.keepTurns({ thread, turns, gone, readTo: readTo && { updatedAt: readTo.updatedAt, runId: readTo.runId } })
    read += runs.length
    after = runs.at(-1) ?? after
    more = runs.length === runsPerStep
  }
  const kept = yield* store.turns(thread)
  let total = kept.ended
  const gone: Array<string> = []
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one turn at a time, so the server answers others between two
  for (const turn of kept.open) {
    const times = measured.get(turn.runId) ?? (yield* measure(thread, turn))?.times
    if (times === undefined) gone.push(turn.runId)
    else total = add(total, times)
  }
  if (gone.length > 0) yield* store.keepTurns({ thread, turns: [], gone })
  yield* Effect.annotateCurrentSpan({ 'usage.turns.read': read, 'usage.turns.open': kept.open.length })

  return total
})

/** The times of a thread's turns, and where they are kept. */
export class UsageTurns {
  static readonly migrations = migrations
  static readonly sqlTurns = sqlTurns
  static readonly sqlKeep = sqlKeep
  static readonly inMemory = inMemory
  static readonly isTurn = isTurn
  static readonly ofThread = ofThread
}
