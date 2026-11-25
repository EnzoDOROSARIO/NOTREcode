import type { TestFailure, TestSummary } from './contracts.ts'

/**
 * Reads the summary and the failures out of Vitest's default text reporter, as a check's output carries it. Adapted
 * from `@dshfiles/test-runs` 0.1.0 `src/vitest-report.ts` (MIT, astahmer/dshfiles): the same line patterns, kept to
 * what a receipt needs (tallies and each failure's test, message and location; no diffs or code frames).
 */

// oxlint-disable-next-line no-control-regex -- terminal colour codes are exactly what this strips
const ansi = /\u001B\[[0-9;]*[A-Za-z]/g
const summaryLine = /^ +(Test Files|Tests) {2}(.+) \((\d+)\)$/
const failHeader = /^ FAIL {2}(?:\|[^|]+\| )?(\S+)(?: > (.+))?$/
const errorLine = /^(\w*(?:Error|Exception)\w*|Error): ?(.*)$/
const locationLine = /^ {0,4}❯ (\S+?:\d+:\d+)$/
const maxFailures = 50

type Tally = TestSummary['tests']

const tally = (text: string, total: number): Tally => {
  const count = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(text)?.[1] ?? 0)
  return { passed: count('passed'), failed: count('failed'), skipped: count('skipped') + count('todo'), total }
}

const parse = (output: string): TestSummary | null => {
  const lines = output.replace(ansi, '').split(/\r?\n/)
  let files: Tally | undefined
  let tests: Tally | undefined
  const failures: Array<TestFailure> = []
  let open: { file: string; name: string; message: string | null; location: string | null } | undefined
  const close = () => {
    if (open !== undefined && failures.length < maxFailures)
      failures.push({ file: open.file, name: open.name, message: open.message ?? '', location: open.location })
    open = undefined
  }
  for (const line of lines) {
    const summary = summaryLine.exec(line)
    if (summary !== null) {
      close()
      const parsed = tally(summary[2] ?? '', Number(summary[3]))
      if (summary[1] === 'Test Files') files = parsed
      else tests = parsed
      continue
    }
    const header = failHeader.exec(line)
    if (header !== null) {
      close()
      open = { file: header[1] ?? '', name: header[2] ?? '(file failed to load)', message: null, location: null }
      continue
    }
    if (open === undefined) continue
    const error = errorLine.exec(line.trim())
    if (error !== null && open.message === null) {
      open.message = `${error[1]}: ${error[2]}`.slice(0, 500)
      continue
    }
    const location = locationLine.exec(line)
    if (location !== null && open.location === null) open.location = location[1] ?? null
  }
  close()
  if (files === undefined || tests === undefined) return null
  return { reporter: 'vitest', files, tests, failures }
}

export class TestReport {
  static readonly parse = parse
}
