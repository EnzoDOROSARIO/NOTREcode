import type { LandingAttention, LandingStatus } from './contracts.ts'
import type { FleetEvent } from './landing-fleet.ts'

/**
 * When a refusal still asks for attention, decided once for every surface (owner, 2026-12-22, the second time: "i still
 * see these need attention \"refused\" landing queue stuff (it should be discard automatically whenever not relevant
 * anymore)"). Twenty rows sat there although nobody could act on them: a newer attempt of the same work had replaced
 * them, main already held their changes, origin had lost their branch, or nobody had touched them for a day.
 *
 * A refusal asks for attention only while somebody could still act on it. Four facts end that, in this order, and the
 * first one that holds names the reason a person reads:
 *
 * 1. a newer attempt of the same work exists (queued, held, running, pushed, refused or machine-failed), so every older
 *    attempt of that work is `replaced by <seq>` and one piece of work asks at most once;
 * 2. its changes are already on main (`on main`);
 * 3. origin no longer has its branch (`gone from origin`);
 * 4. nobody touched it for `refusedStaysFor` (`untouched for 24 h`; `0` never expires).
 *
 * The rule lives here, once, and both reads of the queue carry its answer, so the panel, the CLI, the TUI and the count
 * beside Needs attention cannot disagree. Nothing is deleted: the row, its log and Requeue stay, and Requeue brings the
 * line back with a new attempt of its own.
 */

/** A state that is an attempt at the work: waiting, gating, landed, or a verdict on that attempt. */
const attemptStates = new Set<LandingStatus>(['queued', 'held', 'running', 'pushed', 'refused', 'host-failed'])

/** The two verdicts Needs attention shows: a gate said no, or the machine running it never answered. */
const refusalStates = new Set<LandingStatus>(['refused', 'host-failed'])

/** The states a line waits or gates in: one after a verdict means that verdict is not where the line stands now. */
const openStates = new Set<LandingStatus>(['queued', 'held', 'running'])

/**
 * The work a bookmark belongs to: itself, or the bookmark it counts up from. `l-x-1` and `l-x-2` are two attempts of
 * `l-x`, and a retry of `l-x` itself is pushed as `l-x-2`. The ledger carries a bookmark, a seq, an owner and a time and
 * never a change id, so the name only nominates a pair and the ledger's own order decides it (`answers`).
 */
const stemOf = (bookmark: string): string => /^(.+)-\d+$/u.exec(bookmark)?.[1] ?? bookmark

/** Who a line's newest `queued` event says queued it (`by=thread-6d23…`), the owner a retry keeps. */
const byOf = (event: FleetEvent): string | null => /^by=(\S+)/u.exec(event.detail)?.[1] ?? null

/** A ledger time (`2026-12-22 12:53:10`, what `date '+%F %T'` writes) as local epoch milliseconds. */
const atMillis = (at: string): number | null => {
  const millis = Date.parse(at.replace(' ', 'T'))
  return Number.isFinite(millis) ? millis : null
}

/** One queue line as the rules read it: where it stands now, the attempt that queued it, and its newest verdict. */
interface Standing {
  readonly bookmark: string
  /** Its newest verdict, the state a reader shows; null on a line the ledger only queued so far. */
  readonly verdict: FleetEvent | null
  /** Its newest `queued` event, the attempt a replacement names, and its owner. */
  readonly queued: FleetEvent | null
  readonly by: string | null
  /** The open state an event left it in after its newest verdict; null when that verdict is where it stands. */
  readonly waiting: LandingStatus | null
}

/** Every line the ledger holds events for, in the order the events were appended. */
const standingsOf = (events: ReadonlyArray<FleetEvent>): ReadonlyArray<Standing> => {
  const found = new Map<string, Omit<Standing, 'bookmark'>>()
  for (const event of events) {
    const known = found.get(event.bookmark) ?? { verdict: null, queued: null, by: null, waiting: null }
    const waiting = openStates.has(event.state) ? event.state : null
    const next = waiting === null ? { ...known, verdict: event, waiting } : { ...known, waiting }
    found.set(event.bookmark, event.state === 'queued' ? { ...next, queued: event, by: byOf(event) ?? known.by } : next)
  }

  return [...found].map(([bookmark, line]) => ({ bookmark, ...line }))
}

/** Where a line stands now: the open state it waits in, else its newest verdict, else only its place in the queue. */
const stateOf = (line: Standing): LandingStatus => line.waiting ?? line.verdict?.state ?? 'queued'

/** The bookmarks whose newest verdict is a refusal or a machine failure: the two states Needs attention shows. */
const refusalBookmarks = (events: ReadonlyArray<FleetEvent>): ReadonlyArray<string> =>
  standingsOf(events).flatMap(line => (line.waiting !== null || line.verdict === null || !refusalStates.has(line.verdict.state) ? [] : [line.bookmark]))

/** Every line under the stem of its name, so a refusal is held against its own few attempts and never the whole ledger. */
const byStem = (lines: ReadonlyArray<Standing>): ReadonlyMap<string, ReadonlyArray<Standing>> => Map.groupBy(lines, line => stemOf(line.bookmark))

/**
 * Whether `newer`, a line of the same stem, is the attempt that answers `older`, or a different work. A retry is
 * queued by the same owner as the refusal it answers, after that refusal settled. So `l-pr-80` and `l-pr-81` are not one
 * work (two threads pushed them, and neither was queued after the other's refusal), and neither are `l-batch-9` and
 * `l-batch-10` (both were queued before either refused).
 */
const answers = (older: Standing, newer: Standing): boolean => {
  if (newer.bookmark === older.bookmark) return false
  if (!attemptStates.has(stateOf(newer))) return false
  if (older.by === null || older.by !== newer.by) return false
  const settled = older.verdict?.n ?? null
  const queued = newer.queued?.n ?? null
  if (settled === null || queued === null) return false

  return queued > settled
}

/** A setting's seconds in the words a person reads: `45 s`, `90 min`, `24 h`. */
const staysText = (seconds: number): string => {
  if (seconds % 3_600 === 0) return `${String(seconds / 3_600)} h`
  if (seconds % 60 === 0) return `${String(seconds / 60)} min`

  return `${String(seconds)} s`
}

/** The newest attempt of the work that answered this refusal, by the seq its own `queued` event carries, or null. */
const replacementOf = (refusal: Standing, attempts: ReadonlyArray<Standing>): number | null => {
  const seqs: Array<number> = []
  for (const line of attempts) {
    if (!answers(refusal, line)) continue
    const seq = line.queued?.n ?? null
    if (seq !== null) seqs.push(seq)
  }

  return seqs.toSorted((left, right) => right - left)[0] ?? null
}

/** The first rule that holds, in the owner's order: a newer attempt, main, origin, then time. */
const reasonOf = (input: {
  readonly refusal: Standing
  /** The lines of the refusal's own stem (`byStem`). */
  readonly attempts: ReadonlyArray<Standing>
  readonly landed: ReadonlySet<string>
  readonly gone: ReadonlySet<string>
  readonly now: number
  readonly staysFor: number
}): string | null => {
  const replaced = replacementOf(input.refusal, input.attempts)
  if (replaced !== null) return `replaced by ${String(replaced)}`
  if (input.landed.has(input.refusal.bookmark)) return 'on main'
  if (input.gone.has(input.refusal.bookmark)) return 'gone from origin'
  const touched = atMillis(input.refusal.verdict?.at ?? '')
  if (input.staysFor <= 0 || touched === null) return null
  if (input.now - touched < input.staysFor * 1_000) return null

  return `untouched for ${staysText(input.staysFor)}`
}

/**
 * Why each refusal still asks for attention, and why one no longer does. `needsAttention` is true while somebody could
 * still act on it; `reason` is the words a Recent row says once it does not.
 */
const refusalAttention = (input: {
  readonly events: ReadonlyArray<FleetEvent>
  /** The refusals main@origin already holds under other commits (`makeRefusalFacts`). */
  readonly landed: ReadonlySet<string>
  /** The refusals whose branch origin no longer has (`makeRefusalFacts`). */
  readonly gone: ReadonlySet<string>
  readonly now: number
  /** `refusedStaysFor` in seconds; 0 keeps a refusal for good. */
  readonly staysFor: number
}): ReadonlyMap<string, LandingAttention> => {
  const lines = standingsOf(input.events)
  const stems = byStem(lines)
  const answer = new Map<string, LandingAttention>()
  for (const refusal of lines) {
    if (refusal.waiting !== null || refusal.verdict === null || !refusalStates.has(refusal.verdict.state)) continue
    const reason = reasonOf({
      refusal,
      attempts: stems.get(stemOf(refusal.bookmark)) ?? [],
      landed: input.landed,
      gone: input.gone,
      now: input.now,
      staysFor: input.staysFor,
    })
    answer.set(refusal.bookmark, { needsAttention: reason === null, reason })
  }

  return answer
}

/** The refusal rules, one seam: the two queue reads and the words a Recent row says. */
export const Refusals = { stemOf, staysText, refusalBookmarks, refusalAttention }
