import { Schema } from 'effect'

/**
 * A command a CLI left running after its agent answered, when the CLI does not end (or hand its answer over) before that
 * command does (Antigravity). It says so on its error output only, so the reader of that output writes a line of its own
 * among the CLI's: it is spooled, acknowledged and replayed like any other, and a server that does not know it reads
 * nothing in it.
 */
const LeftoverState = Schema.Union([
  Schema.TaggedStruct('Waiting', {}),
  /** The CLI was stopped: it had not ended after `waitedMs`, nor once its commands were stopped. */
  Schema.TaggedStruct('Stopped', { waitedMs: Schema.Int }),
])

export const LeftoverLine = Schema.Struct({ event: Schema.Literal('leftover'), leftover: LeftoverState })
const encode = Schema.encodeSync(Schema.fromJsonString(LeftoverLine))

/** The name the wait has in the run's journal, and the tool view it reads with. */
export const leftoverTool = 'agent.leftover'

/**
 * How long a turn waits for such a command before NOTREcode stops it. Counted from the agent's end, so it cuts no work of
 * the agent; as long as Pi's limit, because it stops a command and a slow build has to fit in it.
 */
export const leftoverDefaultWaitMs = 1_800_000

export class LeftoverWork {
  static readonly waiting = encode({ event: 'leftover', leftover: { _tag: 'Waiting' } })

  static readonly stopped = (waitedMs: number) => encode({ event: 'leftover', leftover: { _tag: 'Stopped', waitedMs } })
}
