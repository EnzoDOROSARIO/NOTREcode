import { ShardPlan } from './shard-plan.ts'

/**
 * The tests a host skipped, as a part of `shards.note`: a file whose cases need a tool or a platform the host lacks ends
 * green there, and nothing said it proved nothing (emi had no `jq`, 2026-12-23: `council-seats.test.ts` passed gates
 * with every case skipped). Vitest's per-file line carries the count but not the reason, so every such file is named.
 */

interface HostLog {
  readonly host: string
  readonly log: string
}

interface SkippedFile {
  readonly host: string
  readonly file: string
  readonly skipped: number
  readonly tests: number
}

/** Vitest's line for a file: ` ↓  unit  a.test.ts (5 tests | 5 skipped)`, ` ✓  unit  b.test.ts (9 tests | 1 failed | 2 skipped) 12ms`. */
const fileLine = /^ (?:✓|❯|×|↓) +(?:\|?[a-z]+\|? +)?([^ ]+\.test\.[cm]?[jt]sx?) \(([0-9]+) tests?((?: \| [0-9]+ [a-z]+)*)\)/u
const skippedCount = / \| ([0-9]+) skipped/u

/** Names in the note; `tests.log` has the line of every other file. */
const named = 4

/**
 * The files of `files` with a skipped test, the wholly skipped first. A file another host ran whole is proved, and a line
 * for a file outside the plan is a test's own output (a stub's fake Vitest).
 */
const skippedFiles = (input: { readonly logs: ReadonlyArray<HostLog>; readonly files: ReadonlySet<string> }): ReadonlyArray<SkippedFile> => {
  const found = new Map<string, SkippedFile>()
  for (const { host, log } of input.logs) {
    for (const line of ShardPlan.stripAnsi(log).split('\n')) {
      const [, file = '', tests = '0', counts = ''] = fileLine.exec(line) ?? []
      if (!input.files.has(file)) continue
      const skipped = Number(skippedCount.exec(counts)?.[1] ?? 0)
      const known = found.get(file)
      if (known === undefined || skipped < known.skipped) found.set(file, { host, file, skipped, tests: Number(tests) })
    }
  }

  return [...found.values()].filter(({ skipped }) => skipped > 0).toSorted((a, b) => b.skipped / b.tests - a.skipped / a.tests || a.file.localeCompare(b.file))
}

/** `; skipped tests: a.test.ts 5/5 on emi, b.test.ts 2/9 on m1, +3 more`, or nothing. */
const note = (input: { readonly logs: ReadonlyArray<HostLog>; readonly files: ReadonlySet<string> }) => {
  const files = skippedFiles(input)
  if (files.length === 0) return ''
  const names = files.slice(0, named).map(({ host, file, skipped, tests }) => `${file} ${String(skipped)}/${String(tests)} on ${host}`)
  const more = files.length > named ? `, +${String(files.length - named)} more` : ''

  return `; skipped tests: ${names.join(', ')}${more}`
}

export const ShardSkips = { note }
