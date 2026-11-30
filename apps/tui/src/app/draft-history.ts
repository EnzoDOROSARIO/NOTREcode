import type { PasteBlock } from './pastes.ts'

/**
 * Unsent text by thread, kept for one process and one connection: the composer's snapshot — the text, the caret and the
 * collapsed pastes its markers stand for — so switching threads never moves a draft into the wrong thread and never
 * loses one. Nothing outlives the process (a draft is not an operation: `PRINCIPLES.md`), and the store is bounded, so a
 * long session over many threads keeps the recent ones and drops the rest.
 */

/** One thread's unsent composer. */
interface Draft {
  readonly text: string
  readonly caret: number
  readonly pastes: ReadonlyArray<PasteBlock>
}

/**
 * A walk back through the prompts a thread sent (`prompt-history.ts`): the thread it started in, the prompt the composer
 * shows counted from the newest one, and the unsent draft it started from, so walking past the newest prompt gives that
 * draft back. Absent means the composer holds the person's own draft again.
 */
export interface HistoryWalk {
  readonly thread: string | null
  readonly index: number
  readonly draft: { readonly text: string; readonly caret: number; readonly pastes: ReadonlyArray<PasteBlock> }
}

/** The `Ctrl+R` reverse search open over the same prompts: the query typed so far, and the match it landed on. */
export interface HistorySearch {
  readonly query: string
  readonly index: number
}

/**
 * A send the kernel has not answered yet: the composer `submit` cleared, held until the turn starts (the send landed, and
 * the transcript holds the prompt) or the send fails (the person gets it back, caret and paste blocks included).
 */
export interface InFlight {
  /** The thread it was typed in; `null` is the new-thread slot, which the created thread takes over (`retarget`). */
  readonly thread: string | null
  readonly text: string
  readonly caret: number
  readonly pastes: ReadonlyArray<PasteBlock>
}

/** The drafts left behind, most recently left first. `null` is the new-thread slot. */
export interface Drafts {
  readonly slots: ReadonlyArray<{ readonly thread: string | null; readonly draft: Draft }>
  /** Where a history walk stands (`prompt-history.ts`), or absent. */
  readonly walk?: HistoryWalk | undefined
  /** The reverse search over the sent prompts, or absent. */
  readonly search?: HistorySearch | undefined
  /** The send on its way to the kernel, or absent (`InFlight`). */
  readonly inFlight?: InFlight | undefined
}

/** How many threads keep a draft: enough for the threads a session moves between, small enough to stay trivially bounded. */
const limit = 20

const none: Drafts = { slots: [] }

const of = (drafts: Drafts, thread: string | null): Draft | undefined => drafts.slots.find(slot => slot.thread === thread)?.draft

/**
 * The same store with one thread's draft replaced: an empty draft drops the thread's slot instead of holding a blank, and
 * the store keeps only the `limit` most recently left threads. A send on its way to the kernel survives the move: the
 * thread it was typed in is not the thread the person is looking at, and a refused send still owes them their draft.
 */
const keep = (drafts: Drafts, thread: string | null, draft: Draft): Drafts => {
  const rest = drafts.slots.filter(slot => slot.thread !== thread)
  const kept = draft.text === '' && draft.pastes.length === 0 ? rest : [{ thread, draft }, ...rest]
  return { slots: kept.slice(0, limit), ...(drafts.inFlight === undefined ? {} : { inFlight: drafts.inFlight }) }
}

/** The store with a send on its way to the kernel: the composer it cleared, held until the answer (`InFlight`). */
const sending = (drafts: Drafts, inFlight: InFlight): Drafts => ({ slots: drafts.slots, inFlight })

/** The same store without the send: the turn started, so the transcript holds the prompt and the composer owes nothing. */
const landed = (drafts: Drafts): Drafts =>
  drafts.inFlight === undefined
    ? drafts
    : {
        slots: drafts.slots,
        ...(drafts.walk === undefined ? {} : { walk: drafts.walk }),
        ...(drafts.search === undefined ? {} : { search: drafts.search }),
      }

/** The same store with the send's thread renamed: a created thread takes over the new-thread slot it was typed in. */
const retarget = (drafts: Drafts, thread: string): Drafts => (drafts.inFlight === undefined ? drafts : { ...drafts, inFlight: { ...drafts.inFlight, thread } })

export class DraftHistory {
  static readonly limit = limit
  /** No drafts: what a fresh session holds. */
  static readonly empty = none
  static readonly of = of
  static readonly keep = keep
  static readonly sending = sending
  static readonly landed = landed
  static readonly retarget = retarget
}
