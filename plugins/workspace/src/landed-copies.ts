import { Effect } from 'effect'
import type { Jj } from './jj.ts'

/** One revision a landed-copy read asks about: its commit id (a prefix is enough) and its first description line. */
export interface LandedCopyCandidate {
  readonly commitId: string
  readonly subject: string
}

/** A revision's change as jj records it: each path it touched, with the object ids before and after. */
const diffTemplate = String.raw`self.diff().files().map(|f| f.path() ++ ":" ++ f.source().normal_value() ++ ">" ++ f.target().normal_value()).join(" ")`

const rows = (output: string) =>
  output
    .split('\n')
    .filter(line => line.trim().length > 0)
    .map(line => line.split('\t'))

/**
 * The rule Land's count and the History view's Hide landed share: a revision is a copy `base` already holds when a
 * revision of `::base` carries its first description line and the same change. The same change is the same paths and
 * contents on both sides, or else an empty `jj interdiff`. A title alone never counts: work that only shares a title
 * stays to land. Commit ids name content, so each interdiff is read once per process.
 */
export const makeLandedCopies = (jj: Jj) => {
  const sameChange = new Map<string, boolean>()

  const interdiffEmpty = (input: { readonly cwd: string; readonly copy: string; readonly candidate: string }) => {
    const key = `${input.copy}>${input.candidate}`
    const known = sameChange.get(key)
    if (known !== undefined) return Effect.succeed(known)
    return jj.text(['interdiff', '--summary', '--from', input.copy, '--to', input.candidate], { cwd: input.cwd, ignoreWorkingCopy: true }).pipe(
      Effect.map(output => output.length === 0),
      Effect.orElseSucceed(() => false),
      Effect.tap(same => Effect.sync(() => sameChange.set(key, same))),
    )
  }

  /** The commit ids, as given, of the `candidates` that `base` holds as copies. */
  return Effect.fn('jj landed copies')(function* (options: {
    readonly cwd: string
    readonly base: string
    readonly candidates: ReadonlyArray<LandedCopyCandidate>
  }) {
    const candidates = options.candidates.filter(candidate => candidate.subject.trim() !== '')
    if (candidates.length === 0) return new Set<string>()
    const run = { cwd: options.cwd, ignoreWorkingCopy: true }
    const subjects = [...new Set(candidates.map(candidate => candidate.subject.trim()))]
    const copies = new Map<string, Array<{ readonly commitId: string; readonly diff: string }>>()
    const onBase = `::(${options.base}) & (${subjects.map(subject => `subject(exact:${JSON.stringify(subject)})`).join(' | ')})`
    for (const [commitId = '', subject = '', diff = ''] of rows(
      yield* jj.text(
        ['log', '--no-graph', '-r', onBase, '-T', String.raw`commit_id ++ "\t" ++ description.first_line() ++ "\t" ++ ${diffTemplate} ++ "\n"`],
        run,
      ),
    ))
      copies.set(subject.trim(), [...(copies.get(subject.trim()) ?? []), { commitId, diff }])
    const titled = candidates.filter(candidate => copies.has(candidate.subject.trim()))
    if (titled.length === 0) return new Set<string>()
    const diffs = rows(
      yield* jj.text(
        ['log', '--no-graph', '-r', titled.map(candidate => candidate.commitId).join(' | '), '-T', String.raw`commit_id ++ "\t" ++ ${diffTemplate} ++ "\n"`],
        run,
      ),
    )
    const diffOf = (commitId: string) => diffs.find(([full = '']) => full.startsWith(commitId))?.[1] ?? ''

    const landed = yield* Effect.forEach(
      titled,
      candidate =>
        Effect.gen(function* () {
          const matching = copies.get(candidate.subject.trim()) ?? []
          if (matching.some(copy => copy.diff === diffOf(candidate.commitId))) return true
          const same = yield* Effect.forEach(matching, copy => interdiffEmpty({ cwd: options.cwd, copy: copy.commitId, candidate: candidate.commitId }))

          return same.includes(true)
        }),
      { concurrency: 4 },
    )

    return new Set(titled.flatMap((candidate, index) => (landed[index] === true ? [candidate.commitId] : [])))
  })
}
