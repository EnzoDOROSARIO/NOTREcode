import { labelOf, type QuarantineEntry } from './entries.ts'

/**
 * What a quarantine entry must carry, and how long it may stay out of the gate: `main.ts` reads the tree, `entries.ts`
 * holds the data, and the unit suite decides against these two rules without touching either.
 */

/** How long a test may stay out of the gate before the entry itself fails: 14 days, then it is fixed or removed. */
export const maxAgeDays = 14

/** The entry's age in whole days from the day it was quarantined, or `undefined` when `since` is not a `YYYY-MM-DD` date. */
export const ageInDays = (input: { readonly since: string; readonly now: Date }): number | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(input.since)
  if (match === null) return undefined
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const since = Date.UTC(year, month - 1, day)
  const back = new Date(since)
  if (Number.isNaN(since) || back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) return undefined
  const today = Date.UTC(input.now.getUTCFullYear(), input.now.getUTCMonth(), input.now.getUTCDate())
  return Math.round((today - since) / 86_400_000)
}

/** One reason an entry cannot stay in the list: what the entry is, and what it lacks. */
export interface QuarantineProblem {
  readonly entry: string
  readonly problem: string
}

/** Every field a quarantine entry needs, and its age, decided without touching the tree (the file list is checked apart). */
export const problems = (input: { readonly entries: ReadonlyArray<QuarantineEntry>; readonly now: Date }): ReadonlyArray<QuarantineProblem> => {
  const found: Array<QuarantineProblem> = []
  const seen = new Set<string>()
  for (const entry of input.entries) {
    const name = labelOf(entry)
    const fail = (problem: string) => found.push({ entry: name, problem })
    const key = `${entry.file}\u0000${entry.name ?? ''}`
    if (seen.has(key)) fail('is listed twice')
    seen.add(key)
    if (entry.file.trim() === '') fail('names no test file')
    else if (!entry.file.endsWith('.test.ts')) fail('is not a test file: quarantine the file vitest collects, not the code under it')
    if (entry.owner.trim() === '') fail('has no owner: a quarantine without a person is a delete in slow motion')
    if (entry.reason.trim() === '') fail('has no reason: say what flakes, and what the run shows')
    if (entry.issue.trim() === '') fail('links no plan row or issue: the fix needs a home')
    const age = ageInDays({ since: entry.since, now: input.now })
    if (age === undefined) fail(`has an unusable date \`${entry.since}\`: write it as YYYY-MM-DD`)
    else if (age < 0) fail('is dated in the future')
    else if (age >= maxAgeDays)
      fail(`was quarantined ${age} days ago, past the ${maxAgeDays}-day budget: fix the test, or renew the entry with a fresh date and a new owner`)
  }
  return found
}
