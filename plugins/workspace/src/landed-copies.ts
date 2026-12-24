import { GeneratedPaths } from '@notrecode/runtime-contracts/generated-paths'
import { Effect, Option, Schema } from 'effect'
import type { Jj } from './jj.ts'

/** One revision a landed-copy read asks about: its commit id (a prefix is enough) and its first description line. */
export interface LandedCopyCandidate {
  readonly commitId: string
  readonly subject: string
}

/** One file a revision changed, as jj records it: both rename endpoints and the object ids before and after. */
const ChangedFile = Schema.Struct({
  path: Schema.String,
  source: Schema.String,
  target: Schema.String,
  sourcePath: Schema.String,
})
type ChangedFile = typeof ChangedFile.Type
const ChangedFiles = Schema.fromJsonString(Schema.Array(ChangedFile))
const decodeChangedFiles = Schema.decodeUnknownOption(ChangedFiles)

const jjEscapedQuote = String.fromCharCode(92, 34)
const diffTemplate =
  String.raw`"[" ++ self.diff().files().map(|f| "{§path§:" ++ json(f.path()) ++ ",§source§:§" ++ f.source().normal_value() ++ "§,§target§:§" ++ f.target().normal_value() ++ "§,§sourcePath§:" ++ json(if(f.status() == "renamed" || f.status() == "copied", f.source().path(), "")) ++ "}").join(",") ++ "]"`.replaceAll(
    '§',
    jjEscapedQuote,
  )

const filesOf = (diff: string): ReadonlyArray<ChangedFile> => Option.match(decodeChangedFiles(diff), { onNone: () => [], onSome: files => files })

interface LogRow {
  readonly commitId: string
  readonly diff: string
  readonly files: ReadonlyArray<ChangedFile>
}

const logRows = (output: string): ReadonlyArray<LogRow> =>
  output
    .split('\n')
    .filter(line => line.length > 0)
    .map(line => {
      const fields = line.split('\t')
      const diff = fields.at(-1) ?? ''
      return {
        commitId: fields[0] ?? '',
        diff,
        files: filesOf(diff),
      }
    })

/** What a base holds: the commits it points at, and the ids of every commit below them by first description line. */
export interface BaseTitles {
  readonly heads: ReadonlySet<string>
  readonly idsByTitle: ReadonlyMap<string, ReadonlyArray<string>>
}

/** How many bases' titles stay in memory: the trunk of a few repositories, and a moved trunk's last heads. */
const basesKept = 4
/** How much one read may return. The default keeps the last 64 KB and drops the rest, which hid copies in a large repository. */
const maxOutputBytes = 64 * 1024 * 1024
/** How many commits' changed files, and how many compared pairs, stay in memory. */
const rowsKept = 2_000

/** Adds an entry and drops the oldest ones past `kept`; adding a known key again makes it the newest. */
const keep = <K, V>(map: Map<K, V>, key: K, value: V, kept: number) => {
  map.delete(key)
  map.set(key, value)
  for (const oldest of map.keys()) {
    if (map.size <= kept) break
    map.delete(oldest)
  }
}

/**
 * The titles a base holds, read again only when the base moved. A commit id names its whole history, so workspaces and
 * repositories share one entry.
 */
export const makeBaseTitles = (jj: Jj) => {
  const byHeads = new Map<string, BaseTitles>()

  return Effect.fn('jj base titles')(function* (options: { readonly cwd: string; readonly base: string }) {
    const run = { cwd: options.cwd, ignoreWorkingCopy: true }
    const heads = (yield* jj.text(['log', '--no-graph', '-r', options.base, '-T', String.raw`commit_id ++ "\n"`], run)).split('\n').filter(id => id.length > 0)
    const key = heads.toSorted().join(' ')
    const known = byHeads.get(key)
    if (known !== undefined) return known

    const output = yield* jj.text(['log', '--no-graph', '-r', `::(${options.base})`, '-T', String.raw`commit_id ++ "\t" ++ description.first_line() ++ "\n"`], {
      ...run,
      maxOutputBytes,
    })
    const idsByTitle = new Map<string, Array<string>>()
    for (const line of output.split('\n')) {
      const tab = line.indexOf('\t')
      const title = line.slice(tab + 1).trim()
      if (tab === -1 || title === '') continue
      const ids = idsByTitle.get(title)
      if (ids === undefined) idsByTitle.set(title, [line.slice(0, tab)])
      else ids.push(line.slice(0, tab))
    }
    const titles: BaseTitles = { heads: new Set(heads), idsByTitle }
    keep(byHeads, key, titles, basesKept)

    return titles
  })
}

/** A repository-relative path as a jj fileset naming exactly that file, whatever characters it holds. */
const exactFile = (file: string) => `root-file:${JSON.stringify(file)}`

/** The paths a candidate changed in its own source, with a rename's two endpoints, ignoring generated and derived paths. */
const sourcePathsOf = (files: ReadonlyArray<ChangedFile>): ReadonlyArray<string> => {
  const paths = new Set<string>()
  for (const file of files) {
    if (!GeneratedPaths.isGeneratedPath(file.path)) paths.add(file.path)
    if (file.sourcePath !== '' && !GeneratedPaths.isGeneratedPath(file.sourcePath)) paths.add(file.sourcePath)
  }
  return [...paths]
}

/** The candidate's change on `paths`, compared per path by the blobs before and after. */
const changeOnPaths = (files: ReadonlyArray<ChangedFile>, paths: ReadonlySet<string>): string =>
  files
    .filter(file => paths.has(file.path) || (file.sourcePath !== '' && paths.has(file.sourcePath)))
    .map(file => `${file.sourcePath}>${file.path}:${file.source}>${file.target}`)
    .sort()
    .join('\n')

/**
 * The rule Land's count and the History view's Hide landed share: a revision is a copy `base` already holds when a
 * revision of `::base` carries its first description line and the same change on every source path the candidate
 * changed. A rename keeps both endpoints and a deletion its path; generated and derived paths (regenerated files,
 * evidence, captures, screenshots, size budgets) are ignored, and so are paths only the copy changed (a folded
 * regeneration or a copy-only edit). A generated-only candidate requires the whole change to match, never an empty
 * source-path set. A title alone never counts: work that only shares a title stays to land. A commit id names its
 * content, so a commit's changed files and each interdiff are read once while they are among the last
 * `kept`; a rewritten commit has a new id and is read again.
 */
export const makeLandedCopies = (jj: Jj, baseTitles = makeBaseTitles(jj), kept = rowsKept) => {
  const sameChange = new Map<string, boolean>()
  const rowsById = new Map<string, LogRow>()

  /** The changed files of each commit, asked from jj only for the ids not kept. A prefix finds its commit too. */
  const rowsOf = (cwd: string, ids: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const known = ids.flatMap(id => rowsById.get(id) ?? [])
      const missing = [...new Set(ids)].filter(id => !rowsById.has(id))
      const read =
        missing.length === 0
          ? []
          : logRows(
              yield* jj.text(['log', '--no-graph', '-r', missing.join(' | '), '-T', String.raw`commit_id ++ "\t" ++ ${diffTemplate} ++ "\n"`], {
                cwd,
                ignoreWorkingCopy: true,
                maxOutputBytes,
              }),
            )
      const rows = new Map([...known, ...read].map(row => [row.commitId, row]))
      for (const row of rows.values()) keep(rowsById, row.commitId, row, kept)

      return (id: string): LogRow | undefined => rows.get(id) ?? read.find(row => row.commitId.startsWith(id))
    })

  const interdiffEmpty = (input: { readonly cwd: string; readonly copy: string; readonly candidate: string; readonly paths: ReadonlyArray<string> }) => {
    const key = `${input.copy}>${input.candidate}\t${input.paths.join('\0')}`
    const known = sameChange.get(key)
    if (known !== undefined) return Effect.succeed(known)
    return jj
      .text(['interdiff', '--summary', '--from', input.copy, '--to', input.candidate, ...input.paths.map(exactFile)], {
        cwd: input.cwd,
        ignoreWorkingCopy: true,
      })
      .pipe(
        Effect.map(output => output.length === 0),
        Effect.orElseSucceed(() => false),
        Effect.tap(same => Effect.sync(() => keep(sameChange, key, same, kept))),
      )
  }

  /** The commit ids, as given, of the `candidates` that `base` holds as copies. `titles` is the base's own, when the caller has them. */
  return Effect.fn('jj landed copies')(function* (options: {
    readonly cwd: string
    readonly base: string
    readonly candidates: ReadonlyArray<LandedCopyCandidate>
    readonly titles?: BaseTitles
  }) {
    const candidates = options.candidates.filter(candidate => candidate.subject.trim() !== '')
    if (candidates.length === 0) return new Set<string>()
    const { idsByTitle } = options.titles ?? (yield* baseTitles({ cwd: options.cwd, base: options.base }))
    const copyIdsOf = (candidate: LandedCopyCandidate) => idsByTitle.get(candidate.subject.trim()) ?? []
    const titled = candidates.filter(candidate => copyIdsOf(candidate).length > 0)
    if (titled.length === 0) return new Set<string>()
    const rowOf = yield* rowsOf(
      options.cwd,
      titled.flatMap(candidate => [candidate.commitId, ...copyIdsOf(candidate)]),
    )

    const landed = yield* Effect.forEach(
      titled,
      candidate =>
        Effect.gen(function* () {
          const row = rowOf(candidate.commitId)
          const candidateDiff = row?.diff ?? ''
          const candidateFiles = row?.files ?? []
          const sourcePaths = sourcePathsOf(candidateFiles)
          const sourceSet = new Set(sourcePaths)
          const matching = copyIdsOf(candidate).flatMap(id => rowOf(id) ?? [])
          if (matching.some(copy => copy.diff === candidateDiff)) return true
          if (sourcePaths.length > 0) {
            const candidateChange = changeOnPaths(candidateFiles, sourceSet)
            if (matching.some(copy => changeOnPaths(copy.files, sourceSet) === candidateChange)) return true
          }
          const same = yield* Effect.forEach(matching, copy =>
            interdiffEmpty({ cwd: options.cwd, copy: copy.commitId, candidate: candidate.commitId, paths: sourcePaths }),
          )

          return same.includes(true)
        }),
      { concurrency: 4 },
    )

    return new Set(titled.flatMap((candidate, index) => (landed[index] === true ? [candidate.commitId] : [])))
  })
}
