/**
 * The landing queue is one line per workspace: `<workspace> [test paths…]`. Comments and blank lines are allowed, and a
 * workspace appears at most once — a workspace queued twice is a double land of the same commits, which is the mistake
 * the shell queue could make after a crash. Parsing is pure so the CLI and the tests read the same rules.
 */

interface QueueEntry {
  readonly workspace: string
  readonly tests: ReadonlyArray<string>
}

interface QueueProblem {
  readonly line: number
  readonly text: string
  readonly reason: string
}

interface ParsedQueue {
  readonly entries: ReadonlyArray<QueueEntry>
  readonly problems: ReadonlyArray<QueueProblem>
}

const workspacePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

const tokensOf = (line: string) => line.split(/\s+/).filter(token => token !== '')

const isComment = (line: string) => line.trimStart().startsWith('#')

const parseQueue = (text: string): ParsedQueue => {
  const entries: Array<QueueEntry> = []
  const problems: Array<QueueProblem> = []
  const lines = text.split('\n')
  lines.forEach((raw, index) => {
    const line = raw.trim()
    if (line === '' || isComment(raw)) return
    const [workspace = '', ...tests] = tokensOf(line)
    if (!workspacePattern.test(workspace)) {
      problems.push({ line: index + 1, text: raw, reason: `"${workspace}" is not a workspace name` })
      return
    }
    if (entries.some(entry => entry.workspace === workspace)) {
      problems.push({ line: index + 1, text: raw, reason: `"${workspace}" is already queued on an earlier line` })
      return
    }
    entries.push({ workspace, tests })
  })
  return { entries, problems }
}

const renderEntry = (entry: QueueEntry) => [entry.workspace, ...entry.tests].join(' ')

/** The test paths the queue already records for a workspace, so a retry that names none keeps them. */
const knownTests = (text: string, workspace: string): ReadonlyArray<string> =>
  text
    .split('\n')
    .filter(raw => raw.trim() !== '' && !isComment(raw))
    .map(raw => {
      const [first = '', ...tests] = tokensOf(raw.trim())
      return { workspace: first, tests }
    })
    .find(row => row.workspace === workspace)?.tests ?? []

/**
 * Append, moving a re-queued workspace to the end instead of leaving two lines for it. An empty test list means the
 * caller named none — a plain retry — so the row's known paths stay; a nonempty list replaces them.
 */
const enqueue = (text: string, entry: QueueEntry) => {
  const tests = entry.tests.length === 0 ? knownTests(text, entry.workspace) : entry.tests
  const kept = text
    .split('\n')
    .filter(raw => {
      const line = raw.trim()
      if (line === '' || isComment(raw)) return true
      const [workspace = ''] = tokensOf(line)
      return workspace !== entry.workspace
    })
    .filter((raw, index, all) => !(index === all.length - 1 && raw.trim() === ''))
  const body = kept.join('\n')
  const prefix = body === '' ? '' : `${body}\n`
  return `${prefix}${renderEntry({ workspace: entry.workspace, tests })}\n`
}

/** The queue file's one exit: read it, append to it, render the line a scheduler reads back. */
export const FleetQueue = {
  parse: parseQueue,
  enqueue,
  render: renderEntry,
}
