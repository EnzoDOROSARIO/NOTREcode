/**
 * What one chat binding may spend, and the kill switch in front of it. `budgets` owns the counter, the windows and the
 * UTC reset ([plugins/budgets/src/contracts.ts](../../budgets/src/contracts.ts)); this file only turns a
 * `budgets.status` answer into the yes or no the dispatcher needs, and it owns nothing else: a turn is admitted when
 * neither the binding's cap nor the speaker's own cap is used up, and refused with words the author can act on.
 */

/** The ceilings `chat.bind` writes: a binding thread and one speaker, both per UTC day. */
interface Ceilings {
  readonly bindingPerDay: number
  readonly speakerPerDay: number
}

/** One definition `budgets.set` takes, narrowed to what a chat binding sets. */
interface BudgetDocument {
  readonly id: string
  /** `thread` counts the binding's own maocode thread; `participant` gives each speaker their own cap. */
  readonly scope: 'thread' | 'participant'
  readonly subject?: string
  readonly metric: 'tokens'
  readonly window: 'day'
  readonly limit: number
  readonly onExceed: 'deny'
  /** A participant id, or `caller` for the person behind the call. */
  readonly notify: string
}

/** The fields a refusal reads out of one `budgets.status` row: the engine's answer, not a counter of ours. */
interface SpentRow {
  readonly id: string
  /** The thread or participant the row counts; `null` when the budget has no subject. */
  readonly subject: string | null
  readonly spent: number
  readonly limit: number
}

interface Refusal {
  readonly admitted: false
  /** `paused` wins over spend: a paused binding runs no turn at all. `not-served`: no budget to judge by. */
  readonly reason: 'paused' | 'not-served' | 'binding' | 'speaker'
  readonly spent: number | null
  readonly limit: number | null
  /** What the author is told instead of an answer: the owner's own words for a spend refusal, else what to do next. */
  readonly hint: string
}

interface Admission {
  readonly admitted: true
}

const refusal = (input: Omit<Refusal, 'admitted'>): Refusal => ({ admitted: false, ...input })

const admitted: Admission = { admitted: true }

/** A binding already spelled as a budget id, short enough that its `.speaker` suffix still fits in the 64 characters. */
const canonicalBinding = /^[a-z0-9][a-z0-9._-]{0,49}$/

/** Characters of the slug a hashed id keeps: 34 + `-` + 16 leaves the speaker budget exactly 64. */
const slugLimit = 34

/** FNV-1a, 32 bits, over the raw id's UTF-16 code units: a fingerprint with no dependency and no clock. */
const fingerprintOf = (input: string, basis: number): string => {
  let hash = basis
  for (let index = 0; index < input.length; index++) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * The raw id's fingerprint, 16 hex characters: two passes with different seeds, so two bindings that slug alike still
 * name different budgets.
 */
const digestOf = (binding: string): string => fingerprintOf(binding, 0x811c9dc5) + fingerprintOf(binding, 0x01000193)

const messages = {
  paused: (binding: string) => `Chat is paused for ${binding}, so nothing was run. An owner resumes it with \`mao chat resume\`, then mention me again.`,
  notServed: (binding: string) =>
    `No chat budget is served here, so this mention cannot be admitted safely: \`chat.bind\` creates the budgets for ${binding} (\`mao budgets status\` lists the ones that exist).`,
  binding: (spent: number, limit: number) =>
    `This chat has used ${spent} of ${limit} tokens today; the binding cap resets at 00:00 UTC. An owner can raise it after \`mao chat status\`.`,
  speaker: (speaker: string, spent: number, limit: number) =>
    `${speaker} has used ${spent} of ${limit} tokens today in this chat; the cap resets at 00:00 UTC. An owner can raise it after \`mao chat status\`.`,
}

/**
 * The spend ceilings of one chat binding, as `budgets` documents, plus the decision in front of a turn. Every method is
 * pure: the budgets engine and the binding store stay where they are, and the dispatcher passes their answers in.
 */
export class ChatBudget {
  /** Candidate defaults (CB3): 200k tokens per UTC day for the binding, 50k for one speaker. */
  static readonly ceilings: Ceilings = { bindingPerDay: 200_000, speakerPerDay: 50_000 }

  /**
   * The binding's own cap: `chat.<binding>` when the binding is already a budget id, else `chat.<slug>-<digest>` of the
   * raw id. Two bindings never share an id: a slug alone would (`Discord:Guild 7 / General` and
   * `discord-guild-7-general`), and so would two ids differing only past the slug's cut.
   */
  static bindingId(binding: string): string {
    if (canonicalBinding.test(binding)) return `chat.${binding}`
    return `chat.${ChatBudget.slug(binding)}-${digestOf(binding)}`
  }

  /**
   * The per-speaker cap: `chat.<binding>.speaker`, one participant-scoped budget per binding, so two bindings never share
   * a speaker's allowance. The participant is the chat actor the dispatcher attributes the turn to (never a linked
   * person's own did:key), otherwise this cap would also count their work outside chat.
   */
  static speakerBudgetId(binding: string): string {
    return `${ChatBudget.bindingId(binding)}.speaker`
  }

  /** The documents `chat.bind` writes with `budgets.set`: the binding thread's cap, then the cap each speaker counts against. */
  static documents(input: {
    readonly binding: string
    readonly thread: string
    readonly owner: string
    readonly limits?: Ceilings
  }): ReadonlyArray<BudgetDocument> {
    const limits = input.limits ?? ChatBudget.ceilings
    return [
      {
        id: ChatBudget.bindingId(input.binding),
        scope: 'thread',
        subject: input.thread,
        metric: 'tokens',
        window: 'day',
        limit: limits.bindingPerDay,
        onExceed: 'deny',
        notify: input.owner,
      },
      {
        id: ChatBudget.speakerBudgetId(input.binding),
        scope: 'participant',
        metric: 'tokens',
        window: 'day',
        limit: limits.speakerPerDay,
        onExceed: 'deny',
        notify: 'caller',
      },
    ]
  }

  /**
   * Whether this mention may start a turn: not while paused, not without the budgets that judge it, and not once the
   * binding or the speaker has spent its cap. The binding's row is the one counting `thread` — the binding's own
   * maocode thread, never another binding's — and the speaker's row is the one counting `speaker`. `reserve` is the
   * tokens this turn may spend, so two mentions admitted together cannot overspend the cap; at the cap nothing is left
   * and the mention is refused.
   */
  static admission(input: {
    readonly statuses: ReadonlyArray<SpentRow>
    readonly binding: string
    readonly speaker: string
    readonly thread: string
    readonly paused?: ReadonlyArray<string>
    /** The owner's own words for a spend refusal, instead of the default hint. */
    readonly hint?: string
    readonly reserve?: number
  }): Admission | Refusal {
    const binding = input.binding
    if (ChatBudget.isPaused(input.paused ?? [], binding)) return refusal({ reason: 'paused', spent: null, limit: null, hint: messages.paused(binding) })

    const bindingRow = ChatBudget.row(input.statuses, ChatBudget.bindingId(binding), input.thread)
    const speakerRow = ChatBudget.row(input.statuses, ChatBudget.speakerBudgetId(binding), input.speaker)
    if (bindingRow === undefined || speakerRow === undefined)
      return refusal({ reason: 'not-served', spent: null, limit: null, hint: messages.notServed(binding) })

    const reserve = input.reserve ?? 0
    if (bindingRow.spent + reserve >= bindingRow.limit)
      return refusal({
        reason: 'binding',
        spent: bindingRow.spent,
        limit: bindingRow.limit,
        hint: input.hint ?? messages.binding(bindingRow.spent, bindingRow.limit),
      })
    if (speakerRow.spent + reserve >= speakerRow.limit)
      return refusal({
        reason: 'speaker',
        spent: speakerRow.spent,
        limit: speakerRow.limit,
        hint: input.hint ?? messages.speaker(input.speaker, speakerRow.spent, speakerRow.limit),
      })
    return admitted
  }

  /** The bindings paused in this installation: a paused binding admits nothing until an owner resumes it. */
  static pause(paused: ReadonlyArray<string>, binding: string): ReadonlyArray<string> {
    return ChatBudget.isPaused(paused, binding) ? paused : [...paused, binding]
  }

  /** Drops the pause; messages muted while paused are not replayed, so only the next mention is admitted. */
  static resume(paused: ReadonlyArray<string>, binding: string): ReadonlyArray<string> {
    return ChatBudget.isPaused(paused, binding) ? paused.filter(id => id !== binding) : paused
  }

  static isPaused(paused: ReadonlyArray<string>, binding: string): boolean {
    return paused.includes(binding)
  }

  /**
   * A budgets id allows lowercase letters, digits, `.`, `_` and `-` and at most 64 of them (BudgetId in
   * [plugins/budgets/src/contracts.ts](../../budgets/src/contracts.ts)), so the plan's `chat:<binding>` cannot be one: a
   * binding id is already in that charset (`discord-guild-7-general`) and anything else becomes `-`. Room is left for
   * the digest `bindingId` appends and for the `.speaker` suffix.
   */
  private static slug(binding: string): string {
    return binding
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '')
      .slice(0, slugLimit)
  }

  /**
   * The row for one budget id, and for a subject when the budget has no subject of its own (each speaker counts alone).
   * A subject given is the only subject read: a row counting another thread is not this binding's spend.
   */
  private static row(statuses: ReadonlyArray<SpentRow>, id: string, subject?: string): SpentRow | undefined {
    return statuses.find(row => row.id === id && (subject === undefined || row.subject === subject || row.subject === null))
  }
}
