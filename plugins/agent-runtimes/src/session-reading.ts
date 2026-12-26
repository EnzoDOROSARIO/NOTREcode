import { Effect, Option } from 'effect'
import { KeeperClient, type SpooledLine } from './keeper/client.ts'
import { type SessionLine, SessionLines } from './session-lines.ts'

interface SessionSpool {
  readonly home: string
  /** The session's keeper. */
  readonly runId: string
}

/** What the lines a warm session printed before a turn say to that turn. */
export interface SessionReading {
  /** The lines that say which background tasks run, and where the output of each goes. */
  readonly tasks: ReadonlyArray<{ readonly seq: number; readonly line: SessionLine }>
  /** The lines from the first one that names a message of the turn: the session took it already. */
  readonly own: ReadonlyArray<SpooledLine>
  /** Every message `own` names. */
  readonly taken: ReadonlySet<string>
  /** The last line a server acknowledged. */
  readonly acked: number
}

const saysOfTasks = (line: SessionLine) =>
  line.type === 'system' ? line.task_id !== undefined || line.tasks !== undefined : SessionLines.outputsNamed(line).length > 0

/**
 * Reads a warm session's spool once and decodes each line once, for all a turn that joins it asks; none without a spool.
 * `through` is the last line printed before the turn (all of them when absent). `onLine` also sees the ones after it.
 */
const read = Effect.fnUntraced(function* (
  input: SessionSpool & {
    /** The turn's messages. */
    readonly uuids: ReadonlyArray<string>
    readonly through?: number | undefined
    readonly onLine?: (line: SpooledLine, decoded: SessionLine | undefined) => void
  },
) {
  const through = input.through ?? Number.POSITIVE_INFINITY
  const tasks: Array<{ readonly seq: number; readonly line: SessionLine }> = []
  const own: Array<SpooledLine> = []
  const taken = new Set<string>()
  const end = yield* KeeperClient.scanSpool(input, line => {
    const decoded = Option.getOrUndefined(SessionLines.decode(line.text))
    input.onLine?.(line, decoded)
    if (line.seq > through) return
    // Thousands of system lines only say the CLI thinks: none of those is kept.
    if (decoded !== undefined && saysOfTasks(decoded)) tasks.push({ seq: line.seq, line: decoded })
    const named = decoded === undefined ? [] : SessionLines.named(decoded)
    if (own.length === 0 && !named.some(uuid => input.uuids.includes(uuid))) return
    own.push(line)
    for (const uuid of named) taken.add(uuid)
  })

  return Option.map(end, ({ acked }): SessionReading => ({ tasks, own, taken, acked }))
})

/**
 * Finds the messages the CLI gave back (`cancel_async_message`) and never got again: a server that ended in between left
 * them in no queue. One it got again is named on some line under its second name (`SessionLines.takenNow`).
 */
const withdrawals = () => {
  const open = new Set<string>()
  const settle = (text: string) => {
    for (const uuid of open) if (text.includes(SessionLines.takenNow(uuid))) open.delete(uuid)
  }

  return {
    see: (line: SpooledLine, decoded: SessionLine | undefined) => {
      const given = decoded === undefined ? undefined : SessionLines.givenBack(decoded)
      if (given !== undefined) open.add(given)
      settle(line.text)
    },
    /** The second name may also stand before the line that gave the message back: only then is the spool read again. */
    left: Effect.fnUntraced(function* (spool: SessionSpool) {
      if (open.size > 0) yield* KeeperClient.scanSpool(spool, line => settle(line.text))

      return [...open]
    }),
  }
}

export const SessionReadings = { read, withdrawals } as const
