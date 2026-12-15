import type { ThreadFacts } from './facts-contracts.ts'

/** DSH's sections, plus Failed, in the order the list draws them. */
export type ThreadSection = 'needs-you' | 'pinned' | 'active' | 'failed' | 'idle' | 'done' | 'archived'

/** Where a thread sits outside the sections: a row, under its listed parent, in its missing parent's group, or a draft. */
type ThreadPlace = 'row' | 'child' | 'orphan' | 'draft'

type SectionFacts = Pick<ThreadFacts, 'pinned' | 'done' | 'settled' | 'snoozedUntil' | 'waitingOn'>
type PlaceFacts = Pick<ThreadFacts, 'parent' | 'pinned' | 'done' | 'empty' | 'state'>

const order: ReadonlyArray<ThreadSection> = ['needs-you', 'pinned', 'active', 'failed', 'idle', 'done', 'archived']

/**
 * A row's section (DSH's): archived, a run waiting on the person (a question it asked, an approval), pinned, a turn
 * working or waiting, a last turn that failed until it is marked done, done (marked, or settled after the settle delay)
 * or snoozed, else idle. `state` is the facts' state, or the live one a page read from `agent.events` since.
 */
const sectionOf = (input: { readonly archived: boolean; readonly state: ThreadFacts['state']; readonly facts: SectionFacts | undefined }): ThreadSection => {
  const facts = input.facts
  if (input.archived) return 'archived'
  if (input.state === 'waiting' && (facts?.waitingOn ?? '') !== '') return 'needs-you'
  if (facts?.pinned === true) return 'pinned'
  if (input.state === 'working' || input.state === 'waiting') return 'active'
  if (input.state === 'failed' && facts?.done !== true) return 'failed'
  if (facts?.done === true || facts?.settled === true || (facts?.snoozedUntil ?? null) !== null) return 'done'
  return 'idle'
}

/**
 * Where a thread sits: under its parent when the parent is listed, in that parent's group when it is not, an empty
 * draft when nothing was ever sent in it (`emptyMarked`: the page it was read on says so) and it is neither used, open
 * nor marked, else a row of its section.
 */
const placeOf = (input: {
  readonly facts: PlaceFacts | undefined
  readonly listed: (thread: string) => boolean
  readonly emptyMarked: boolean
  readonly open: boolean
  readonly archived: boolean
}): ThreadPlace => {
  const facts = input.facts
  const parent = facts?.parent ?? null
  if (parent !== null) return input.listed(parent) ? 'child' : 'orphan'
  // A thread the reader marked (pinned, done) is theirs to keep in its section, however empty.
  const marked = facts?.pinned === true || facts?.done === true
  // Facts can overrule the page: a thread with an agent message or a running or recorded turn was used.
  const used = facts !== undefined && (facts.empty === false || facts.state !== 'idle')
  return input.emptyMarked && !used && !input.open && !marked && !input.archived ? 'draft' : 'row'
}

/**
 * Each section's rows over every unarchived thread and its facts, as the list would place them with all of them
 * loaded: a thread whose page says nothing was sent in it is a draft by its own facts (`empty`).
 */
const count = (input: { readonly facts: ReadonlyArray<SectionFacts & PlaceFacts & Pick<ThreadFacts, 'thread'>>; readonly open: ReadonlyArray<string> }) => {
  const listed = new Set(input.facts.map(facts => facts.thread))
  const open = new Set(input.open)
  const rows = input.facts.flatMap(facts =>
    placeOf({ facts, listed: thread => listed.has(thread), emptyMarked: facts.empty, open: open.has(facts.thread), archived: false }) === 'row'
      ? [sectionOf({ archived: false, state: facts.state, facts })]
      : [],
  )
  const inside = (section: ThreadSection) => rows.filter(each => each === section).length

  return {
    'needs-you': inside('needs-you'),
    pinned: inside('pinned'),
    active: inside('active'),
    failed: inside('failed'),
    idle: inside('idle'),
    done: inside('done'),
  }
}

/**
 * Where the thread list draws a thread, as data: `threads.counts` counts every thread with these rules and the list
 * places its loaded rows with them, so a section's count and its rows never disagree on what belongs in it.
 */
export class ThreadSections {
  static readonly order = order
  static readonly sectionOf = sectionOf
  static readonly placeOf = placeOf
  static readonly count = count
}
