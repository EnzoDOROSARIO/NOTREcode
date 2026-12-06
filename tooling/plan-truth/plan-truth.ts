import { Effect, FileSystem, Path } from 'effect'

/**
 * Plan rows that still say "not started" while main already holds what they name: a test file that exists, or an
 * operation id the SDK lists. A warning list for the lead's pass, never a gate (plans/work/plan-truth-check.md, PT1):
 * a test file can exist because another slice created it or because the row only adds a case, so a person decides.
 */

/** A status cell or VISION marker that claims nothing is built. */
const openStatus = /^(?:open|○|not started|nothing built)$/iu
const visionOpenLine = /^\d+\.\s+○\s/u
const backticked = /`([^`\n]+)`/gu
const testFile = /^[\w.@-]+(?:\/[\w.@-]+)+\.test\.ts$/u
const operationId = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/u

interface OpenRow {
  readonly file: string
  readonly line: number
  /** The row's first cell (the slice or decision id), or the VISION line number. */
  readonly label: string
  readonly names: ReadonlyArray<string>
}

interface Suspect {
  readonly row: OpenRow
  readonly name: string
  readonly kind: 'test file' | 'operation'
}

const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\|/u, '')
    .replace(/\|$/u, '')
    .split('|')
    .map(cell => cell.trim())

const namesOf = (text: string) => [...text.matchAll(backticked)].map(match => (match[1] ?? '').trim().replace(/:\d+(?:-\d+)?$/u, ''))

/** Every table row or VISION line of one Markdown file whose status says nothing is built, with its backticked names. */
const openRows = (input: { readonly file: string; readonly text: string }): ReadonlyArray<OpenRow> =>
  input.text.split('\n').flatMap((line, index): ReadonlyArray<OpenRow> => {
    if (visionOpenLine.test(line)) return [{ file: input.file, line: index + 1, label: line.split('.')[0] ?? '', names: namesOf(line) }]
    if (!line.trimStart().startsWith('|')) return []
    const cells = cellsOf(line)
    if (!cells.some(cell => openStatus.test(cell))) return []
    return [{ file: input.file, line: index + 1, label: cells[0] ?? '', names: namesOf(line) }]
  })

/** The names an open row carries that exist: the claim "not started" is suspect for each. */
const suspectsOf = (input: {
  readonly rows: ReadonlyArray<OpenRow>
  readonly fileExists: (path: string) => boolean
  readonly operations: ReadonlySet<string>
}): ReadonlyArray<Suspect> =>
  input.rows.flatMap(row =>
    [...new Set(row.names)].flatMap((name): ReadonlyArray<Suspect> => {
      if (testFile.test(name) && input.fileExists(name)) return [{ row, name, kind: 'test file' }]
      if (operationId.test(name) && input.operations.has(name)) return [{ row, name, kind: 'operation' }]
      return []
    }),
  )

/** The operation ids the generated SDK table lists: what `mao ops list` exposes on main. */
const operationsOf = (generated: string): ReadonlySet<string> => new Set([...generated.matchAll(/^\s+"([^"]+)",$/gmu)].map(match => match[1] ?? ''))

const render = (suspect: Suspect) =>
  `⚠ ${suspect.row.file}:${suspect.row.line} ${suspect.row.label}: says not started, but the ${suspect.kind} \`${suspect.name}\` exists — mark it ◐/landed or say what is still missing`

const operationsTable = 'packages/sdk/src/generated/operations.ts'

/** Reads `plans/*.md`, `plans/work/*.md` and VISION.md under `root` and returns the suspect rows, never failing on one. */
const check = Effect.fn('PlanTruth.check')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const markdownIn = (dir: string) =>
    fs.readDirectory(path.join(root, dir)).pipe(
      Effect.map(entries => entries.filter(entry => entry.endsWith('.md')).map(entry => `${dir}/${entry}`)),
      Effect.orElseSucceed(() => []),
    )
  const files = ['VISION.md', ...(yield* markdownIn('plans')), ...(yield* markdownIn('plans/work'))].toSorted()
  const rows = yield* Effect.forEach(files, file =>
    fs.readFileString(path.join(root, file)).pipe(
      Effect.map(text => openRows({ file, text })),
      Effect.orElseSucceed(() => []),
    ),
  )
  const candidates = [...new Set(rows.flat().flatMap(row => row.names.filter(name => testFile.test(name))))]
  const present = new Set<string>()
  yield* Effect.forEach(candidates, name =>
    fs.exists(path.join(root, name)).pipe(
      Effect.map(exists => (exists ? present.add(name) : present)),
      Effect.orElseSucceed(() => present),
    ),
  )
  const generated = yield* fs.readFileString(path.join(root, operationsTable)).pipe(Effect.orElseSucceed(() => ''))
  return suspectsOf({ rows: rows.flat(), fileExists: name => present.has(name), operations: operationsOf(generated) })
})

export const PlanTruth = { openRows, suspectsOf, operationsOf, render, check }
