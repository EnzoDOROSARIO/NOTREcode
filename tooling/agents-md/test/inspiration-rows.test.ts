import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * VISION 15.2: what we adopt, adapt or reject from another project is recorded with the reason. `plans/15-inspiration.md`
 * is that record, one row per idea, and a row whose verdict cell says nothing re-checkable — or whose reason cell is
 * empty — is a decision nobody can audit later. Columns are found by header name, so a table may carry extra columns,
 * and a table that states no verdict (the tag legend, a survey of what a product does) is skipped rather than read as a
 * recommendation.
 *
 * Two vocabularies appear in the file and both are allowed: the three verdicts it defines in its own Tags table, and the
 * plans status a row uses while it is not yet a decision (`CANDIDATE`, `DEFERRED`, read from the plans legend). A plan
 * tag may be abbreviated in a cell (`DEFER` for `DEFERRED`), so a tag shorter than a plan status still counts when it is
 * that status's prefix; anything else fails, which is what keeps a typo from passing as a verdict.
 */

/** The verdicts `plans/15-inspiration.md` defines in its own Tags table. */
const verdicts = ['ADOPT', 'ADAPT', 'REJECT']

/** One table row that cannot be read as a verdict with its reason. */
export interface Problem {
  readonly row: string
  readonly column: 'verdict' | 'reason'
  readonly detail: string
}

const cells = (line: string): ReadonlyArray<string> =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(cell => cell.trim())

const isSeparator = (line: string): boolean => /^\|?[\s:|-]+\|[\s:|-]*$/.test(line.trim()) && line.includes('-')

/** The backticked uppercase names in the first column of every table in `text`: the plans legend's status tags. */
const planTags = (text: string): ReadonlyArray<string> => Array.from(text.matchAll(/^\|\s*`([A-Z][A-Z-]*)`/gm), match => match[1] ?? '')

const statesAVerdict = (tag: string, allowed: ReadonlyArray<string>): boolean => {
  const name = tag.replace(/`/g, '').split(/\s+/)[0]?.toUpperCase() ?? ''
  if (name === '') return false
  if (verdicts.includes(name) || allowed.includes(name)) return true
  return name.length >= 4 && allowed.some(status => status.startsWith(name))
}

/** Every table in `text` that carries both a verdict column and a reason column, read by header name. */
const problemsOf = (text: string, allowed: ReadonlyArray<string>): ReadonlyArray<Problem> => {
  const problems: Array<Problem> = []
  const lines = text.split('\n')
  let header: ReadonlyArray<string> | null = null
  for (const [index, line] of lines.entries()) {
    if (!line.trimStart().startsWith('|')) {
      header = null
      continue
    }
    if (header === null) {
      const next = lines[index + 1]
      header = next !== undefined && isSeparator(next) ? cells(line).map(cell => cell.toLowerCase()) : null
      continue
    }
    if (isSeparator(line)) continue
    const verdictAt = header.findIndex(cell => cell === 'tag' || cell === 'verdict')
    const reasonAt = header.findIndex(cell => cell === 'why' || cell === 'reason')
    if (verdictAt < 0 || reasonAt < 0) continue
    const row = cells(line)
    const name = row[0] ?? line
    const tag = row[verdictAt] ?? ''
    const why = row[reasonAt] ?? ''
    if (!statesAVerdict(tag, allowed)) {
      problems.push({ row: name, column: 'verdict', detail: `"${tag}" is not a verdict or a plans status` })
    }
    if (why.replace(/`/g, '').trim() === '') problems.push({ row: name, column: 'reason', detail: 'no reason' })
  }
  return problems
}

const report = (problems: ReadonlyArray<Problem>): string => problems.map(problem => `${problem.row}: ${problem.column} — ${problem.detail}`).join('\n')

/** The same shape as the file's own tables, one column added in the middle: columns are found by name, not index. */
const sample = [
  '| #   | Idea                  | Tag      | Why                   | Owner |',
  '| --- | --------------------- | -------- | --------------------- | ----- |',
  '| A1  | Take the good idea    | `ADOPT`  | It lands on `runs`.   | us    |',
  '| A2  | Reshape the other one | `ADAPT`  | The contracts differ. | us    |',
  '| A3  | Skip the third        | `REJECT` | Bloat.                | us    |',
  '',
].join('\n')

describe('plans/15-inspiration.md', () => {
  it.effect('every recommendation row states adopt, adapt or reject and says why', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const text = yield* fs.readFileString(path.join(root, 'plans/15-inspiration.md'))
      const allowed = planTags(yield* fs.readFileString(path.join(root, 'plans/README.md')))
      assert.isNotEmpty(allowed, 'the plans legend still lists its status tags')
      const problems = problemsOf(text, allowed)
      assert.deepStrictEqual(problems, [], `rows without a re-checkable verdict:\n${report(problems)}`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('reads a blanked reason and an unknown tag off a copy, so the check fails when the record rots', () => {
    assert.deepStrictEqual(problemsOf(sample, []), [])

    const blanked = sample.replace('It lands on `runs`.', ' ')
    assert.deepStrictEqual(problemsOf(blanked, []), [{ row: 'A1', column: 'reason', detail: 'no reason' }])

    const wrong = sample.replace('`REJECT`', '`MAYBE`')
    assert.deepStrictEqual(problemsOf(wrong, []), [{ row: 'A3', column: 'verdict', detail: '"`MAYBE`" is not a verdict or a plans status' }])
  })

  it('accepts the plans status a row carries before it is a decision, abbreviations included', () => {
    const planned = sample.replace('`ADAPT`', '`CANDIDATE`').replace('`REJECT`', '`DEFER`')
    assert.deepStrictEqual(problemsOf(planned, ['CANDIDATE', 'DEFERRED', 'DECIDED']), [])
    // An abbreviation only counts when it prefixes a status the legend actually lists.
    assert.deepStrictEqual(
      problemsOf(planned, ['CANDIDATE', 'DECIDED']).map(problem => problem.row),
      ['A3'],
      'DEFER is not a status of this legend, so it is a finding',
    )
  })

  it('skips the tag legend and any table without a reason column, which state no recommendation', () => {
    const legend = ['| Tag     | Meaning   |', '| ------- | --------- |', '| `ADOPT` | Take it.  |', ''].join('\n')
    assert.deepStrictEqual(problemsOf(legend, []), [])
    assert.deepStrictEqual(problemsOf('no table here\n', []), [])
  })
})
