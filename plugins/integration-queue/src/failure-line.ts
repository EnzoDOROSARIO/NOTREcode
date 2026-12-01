/**
 * The line a failed check is quoted by. A check's output ends with its own summary — `oxlint: 0 errors, 556 warnings
 * within caps.`, `Tests  1 failed | 2 passed (3)` — and that summary is printed after, or instead of, the failing line. A
 * refused landing quoted the summary, so the note and `integration.parked` said the gate failed on a line that reports a
 * pass; the person and the automation that wake on the event need the line that failed.
 *
 * One pattern list, no per-tool parser and no setting: the first line that says it failed wins, a line whose only counts
 * are zero or that reports a pass is never it, and an output that says nothing about failing keeps the first line it
 * printed (a shell check's own words are the report). The result is bounded to what a note carries.
 */

/** How a line says it failed: a word every runner uses for that, or the mark each of them prints next to a failing case. */
const failurePattern = /\berror|\bfail|over cap|not ok|[✗×]|TS\d+/i

/** A summary that points at the lines above it (`Format issues found in above 1 files`): the files are the failing line. */
const pointsAbove = /\babove\b/i

/** A summary that reports a pass: the run stayed within its caps. */
const withinCaps = /\bwithin caps\b/i

/** The counts a summary reports, in the words the tools use for them. */
const counts = /(\d+)\s+(?:errors?|fail(?:ed|s|ures?)?|warnings?|issues?)/g

/** How much of a line a note or the parked event keeps. */
const bound = 500

/** Whether a line reports a pass: within its caps, every count zero, or passed without a failing word anywhere in it. */
const reportsPass = (line: string): boolean => {
  if (withinCaps.test(line)) return true
  const counted = [...line.matchAll(counts)].map(match => Number(match[1]))
  if (counted.length > 0 && counted.every(count => count === 0)) return true
  return /\bpassed\b/i.test(line) && !failurePattern.test(line)
}

/** The line a failed check printed that says what failed: the failing line itself, else the first one it printed. */
export const failureLine = (output: string): string => {
  const lines = output
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
  const first = lines[0] ?? ''
  const failing = lines.find(line => !reportsPass(line) && failurePattern.test(line))
  if (failing === undefined) return first.slice(0, bound)
  // A summary that points above names no failure itself: what it points at is the file it would rewrite.
  return (pointsAbove.test(failing) ? first : failing).slice(0, bound)
}
