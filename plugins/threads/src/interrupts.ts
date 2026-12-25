import { Option, Schema } from 'effect'

/**
 * The message extension the agent loop posts when a turn is stopped (cancelled or paused): every channel (web and TUI
 * timelines, `notre threads show`) reads who stopped it from these parts, as Claude Code's `Interrupt` event says it.
 */
export const interruptPartKind = 'agent.interrupt'

export const Interrupt = Schema.Struct({
  runId: Schema.String,
  state: Schema.Literals(['cancelled', 'paused']),
  /**
   * Who stopped it, as the run recorded it (`runs` `StoppedBy`): `as` is person, agent, timeout, parent or service, and
   * `via` is the surface the caller came in through (`cli`, `web`, …) when its entry point knew it. Both stay open strings
   * here: this contract is read by every surface and imports nothing from the runs plugin.
   */
  by: Schema.Struct({ id: Schema.String, as: Schema.String, via: Schema.optionalKey(Schema.String) }),
  reason: Schema.NullOr(Schema.String),
})
export type Interrupt = typeof Interrupt.Type

const decodeInterrupt = Schema.decodeUnknownOption(Interrupt)

/** An `agent.interrupt` part's data; undefined when it does not decode. */
const decode = (data: unknown): Interrupt | undefined => Option.getOrUndefined(decodeInterrupt(data))

/** The reasons a stop carries when nobody gave one: the line says nothing more. */
const defaultReasons = new Set(['cancelled', 'paused'])

const budgetPrefix = 'budgets/'

/**
 * Who reads a stop notice: their own participant id, the surface they read it on and display names. A stop the reader's
 * own page made reads "Stopped by you"; the same person stopping it from their terminal reads "Stopped from the CLI".
 */
interface InterruptReader {
  /** The reading participant's id: only their own stop, from the surface they read it on, says "you". */
  readonly me?: string | undefined
  /** The surface the reader reads on (`web`, `tui`, `cli`): a stop from another one names that one. */
  readonly channel?: string | undefined
  /** Display names by participant id; an unresolved id prints itself. */
  readonly nameOf?: ((id: string) => string) | undefined
}

/** Where a stop came from, in words: "the CLI", "the web page", or the name a surface gives itself. */
const surfaceOf = (channel: string): string => {
  switch (channel) {
    case 'cli':
      return 'the CLI'
    case 'web':
      return 'the web page'
    case 'automation':
      return 'a page a program drives'
    case 'tui':
      return 'the TUI'
    case 'mcp':
      return 'an MCP client'
    case 'worker':
      return 'a worker'
    case 'sdk':
      return 'the SDK'
    case 'other':
      return 'another client'
    default:
      return `the ${channel}`
  }
}

/** Who, in words: the reader's own page, the surface it came from, a person by name, an agent by id, the budget guard. */
const whoOf = (interrupt: Interrupt, reader: InterruptReader): string => {
  const by = interrupt.by
  const nameOf = reader.nameOf ?? ((id: string) => id)
  switch (by.as) {
    case 'person': {
      if (by.id !== reader.me) return `by ${nameOf(by.id)}`
      // A record written before the surface was kept cannot say where it came from: the reader's own stop stays "you".
      if (by.via === undefined || by.via === reader.channel) return 'by you'
      return `from ${surfaceOf(by.via)}`
    }
    case 'agent':
      return `by agent ${by.id.replace(/^agent:/u, '')}`
    default:
      return by.id.startsWith(budgetPrefix) ? `by budget ${by.id.slice(budgetPrefix.length)}` : `by ${by.id}`
  }
}

/** One line a timeline or a transcript draws for a stopped turn. */
const describe = (interrupt: Interrupt, reader: InterruptReader = {}): string => {
  const verb = interrupt.state === 'paused' ? 'Paused' : 'Stopped'
  if (interrupt.by.as === 'timeout') return `${verb}: timed out`
  if (interrupt.by.as === 'parent') return `${verb} with its parent run`
  const reason = interrupt.reason === null || defaultReasons.has(interrupt.reason) ? '' : `: ${interrupt.reason}`
  return `${verb} ${whoOf(interrupt, reader)}${reason}`
}

export const Interrupts = { decode, describe } as const
