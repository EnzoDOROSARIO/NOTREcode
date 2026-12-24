import { TextKit } from '@notrecode/runtime-contracts/text'
import { Schema } from 'effect'
import { SlotPlace } from './run-schemas.ts'

export { SlotPlace }

/**
 * "26 of 26 slots taken". Not "running": a turn that waits for an approval holds its slot and is not in the status bar's
 * running count. A person's own turn never waits, so more can be taken than the limit: "3 of 1" would read as a fault.
 */
const taken = ({ limit, working }: SlotPlace): string =>
  limit === undefined || working > limit
    ? `${TextKit.plural({ count: working, one: 'slot' })} taken${limit === undefined ? '' : `, limit ${limit}`}`
    : `${working} of ${TextKit.plural({ count: limit, one: 'slot' })} taken`

/** Where the turn stands, for a place too narrow for the sentence: "5 ahead". */
const short = (place: SlotPlace): string => (place.at <= 1 ? 'Next' : `${place.at - 1} ahead`)

/** One row of a list, where the counts stand elsewhere: "Waiting to start, 5 ahead". */
const rowStart = 'Waiting to start, '
const row = (place: SlotPlace): string => `${rowStart}${place.at <= 1 ? 'next' : short(place)}`

/** `row`'s words where they do not fit beside a name: "5 ahead". Any other words stay as they are. */
const shortened = (words: string): string => (words.startsWith(rowStart) ? words.slice(rowStart.length) : words)

/** What is happening first, then the place: "6 of 6 in line" read as if everything were done (orchestrator, 2026-12-24). */
const sentence = (place: SlotPlace): string => `Waiting to start: ${place.at <= 1 ? 'next' : short(place)}, ${taken(place)}`

/** The words every surface says about a turn in line: the run's reason, the thread's header and line, the CLI's rows. */
export const SlotWords = { short, row, shortened, sentence, taken }

export const sameSlotPlace: (left: SlotPlace, right: SlotPlace) => boolean = Schema.toEquivalence(SlotPlace)
