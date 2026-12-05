import { Option, Schema } from 'effect'

/**
 * The message extension the agent loop posts when a turn is stopped (cancelled or paused): every channel (web and TUI
 * timelines, `mao threads show`) reads who stopped it from these parts, as Claude Code's `Interrupt` event says it.
 */
export const interruptPartKind = 'agent.interrupt'

export const Interrupt = Schema.Struct({
  runId: Schema.String,
  state: Schema.Literals(['cancelled', 'paused']),
  /** Who stopped it, as the run recorded it (`runs` `StoppedBy`): `as` is person, agent, timeout, parent or service. */
  by: Schema.Struct({ id: Schema.String, as: Schema.String }),
  reason: Schema.NullOr(Schema.String),
})
export type Interrupt = typeof Interrupt.Type

const decodeInterrupt = Schema.decodeUnknownOption(Interrupt)

/** An `agent.interrupt` part's data; undefined when it does not decode. */
const decode = (data: unknown): Interrupt | undefined => Option.getOrUndefined(decodeInterrupt(data))

/** The reasons a stop carries when nobody gave one: the line says nothing more. */
const defaultReasons = new Set(['cancelled', 'paused'])

const budgetPrefix = 'budgets/'

/** Who, in words: a person by name, an agent by id, the budget guard by budget. */
const whoOf = (by: Interrupt['by'], nameOf: (id: string) => string): string => {
  switch (by.as) {
    case 'person':
      return `by ${nameOf(by.id)}`
    case 'agent':
      return `by agent ${by.id.replace(/^agent:/u, '')}`
    default:
      return by.id.startsWith(budgetPrefix) ? `by budget ${by.id.slice(budgetPrefix.length)}` : `by ${by.id}`
  }
}

/** One line a timeline or a transcript draws for a stopped turn. */
const describe = (interrupt: Interrupt, nameOf: (id: string) => string = id => id): string => {
  const verb = interrupt.state === 'paused' ? 'Paused' : 'Stopped'
  if (interrupt.by.as === 'timeout') return `${verb}: timed out`
  if (interrupt.by.as === 'parent') return `${verb} with its parent run`
  const reason = interrupt.reason === null || defaultReasons.has(interrupt.reason) ? '' : `: ${interrupt.reason}`
  return `${verb} ${whoOf(interrupt.by, nameOf)}${reason}`
}

export const Interrupts = { decode, describe } as const
