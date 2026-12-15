import { labelOf, type QuarantineEntry } from './entries.ts'

/**
 * What a quarantine entry must carry, and how long it may stay out of the gate: `main.ts` reads the tree, `entries.ts`
 * holds the data, and the unit suite decides against these two rules without touching either.
 */

/** How long a test may stay out of the gate before the entry itself fails: 14 days, then it is fixed or removed. */
export const maxAgeDays = 14

/**
 * F1: how long an entry that carries an expiry may last, from its `since` to its `expires`. A quarantine is a promise to
 * fix a test, not a place to put it: seven days, then the owner renews it deliberately or the test is fixed.
 */
export const maxQuarantineDays = 7

/** The failure-rate ceiling an entry may declare: at most a quarter of its runs, or it is broken rather than flaky. */
const maxCeiling = 0.25

/** The platforms an entry may name; `any` covers all of them. */
const platforms = ['any', 'darwin', 'linux'] as const

/** Whether `text` is a real calendar day written `YYYY-MM-DD` (`2026-02-31` is not one, whatever `Date` rolls it over to). */
const isDay = (text: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(text)
  if (match === null) return false
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const at = new Date(Date.UTC(year, month - 1, day))
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day
}

/** The entry's age in whole days from the day it was quarantined, or `undefined` when `since` is not a `YYYY-MM-DD` date. */
export const ageInDays = (input: { readonly since: string; readonly now: Date }): number | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(input.since)
  if (match === null) return undefined
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const since = Date.UTC(year, month - 1, day)
  const back = new Date(since)
  if (Number.isNaN(since) || back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) return undefined
  const today = Date.UTC(input.now.getUTCFullYear(), input.now.getUTCMonth(), input.now.getUTCDate())
  // A `now` that is not a date (`new Date('2026-02-31')`, a typo in `--now`) is unusable, like the `since` above.
  if (Number.isNaN(today)) return undefined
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
    // F1: the fields a waiver reads. Each one is checked here so a malformed entry cannot waive anything by accident.
    if (entry.platform !== undefined && !platforms.some(platform => platform === entry.platform))
      fail(`names platform \`${entry.platform}\`: write one of ${platforms.join(', ')}`)
    if (entry.ceiling !== undefined && (!(entry.ceiling > 0) || entry.ceiling > maxCeiling))
      fail(`declares a ceiling of ${entry.ceiling}: a flake rate is in (0, ${maxCeiling}], above it the test is broken rather than flaky`)
    if (entry.signature !== undefined && entry.signature.trim() === '')
      fail('names an empty signature: drop the field (it then waives nothing) or write the failure it was given for')
    if (entry.expires === undefined) continue
    if (!isDay(entry.expires)) {
      fail(`has an unusable expiry \`${entry.expires}\`: write it as YYYY-MM-DD`)
      continue
    }
    const span = ageInDays({ since: entry.since, now: new Date(Date.UTC(...dayParts(entry.expires))) })
    if (span === undefined) fail(`has an unusable expiry \`${entry.expires}\`: write it as YYYY-MM-DD`)
    else if (span < 0) fail(`expires before it starts (${entry.since} → ${entry.expires})`)
    else if (span > maxQuarantineDays)
      fail(`lasts ${span} days, past the ${maxQuarantineDays}-day quarantine: renew it with a fresh date and an owner, or fix the test`)
    const left = ageInDays({ since: entry.expires, now: input.now })
    if (left !== undefined && left > 0) fail(`expired ${left} days ago: fix the test, or renew the entry with a fresh date and an owner`)
  }
  return found
}

/** `YYYY-MM-DD` as the `[year, monthIndex, day]` `Date.UTC` takes, for a day `isDay` already accepted. */
const dayParts = (text: string): [number, number, number] => {
  const [year = 1970, month = 1, day = 1] = text.split('-').map(Number)
  return [year, month - 1, day]
}
