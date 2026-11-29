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

/** The drafts left behind, most recently left first. `null` is the new-thread slot. */
export interface Drafts {
  readonly slots: ReadonlyArray<{ readonly thread: string | null; readonly draft: Draft }>
  /** Where a history walk stands (`prompt-history.ts`), or absent. */
  readonly walk?: HistoryWalk | undefined
  /** The reverse search over the sent prompts, or absent. */
  readonly search?: HistorySearch | undefined
}

/** How many threads keep a draft: enough for the threads a session moves between, small enough to stay trivially bounded. */
const limit = 20

const none: Drafts = { slots: [] }

const of = (drafts: Drafts, thread: string | null): Draft | undefined => drafts.slots.find(slot => slot.thread === thread)?.draft

/**
 * The same store with one thread's draft replaced: an empty draft drops the thread's slot instead of holding a blank, and
 * the store keeps only the `limit` most recently left threads.
 */
const keep = (drafts: Drafts, thread: string | null, draft: Draft): Drafts => {
  const rest = drafts.slots.filter(slot => slot.thread !== thread)
  const kept = draft.text === '' && draft.pastes.length === 0 ? rest : [{ thread, draft }, ...rest]
  return { slots: kept.slice(0, limit) }
}

export class DraftHistory {
  static readonly limit = limit
  /** No drafts: what a fresh session holds. */
  static readonly empty = none
  static readonly of = of
  static readonly keep = keep
}
