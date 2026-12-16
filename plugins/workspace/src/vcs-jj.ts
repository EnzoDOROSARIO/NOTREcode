import { Effect } from 'effect'
import { type Revision, WorkspaceIoFailure, WorkspaceRevisionMissing } from './contracts.ts'
import { FileChanges } from './file-changes.ts'
import { fileListLimit } from './ignored-files.ts'
import type { Jj } from './jj.ts'
import { truncatedListing, type VcsBackend } from './vcs-backend.ts'

/** A repository-relative path as a jj fileset naming exactly that file, whatever characters it holds. */
const exactFile = (file: string) => `root-file:"${file.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`

/**
 * Whether what `tip` changed since it forked from `base` already reads the same at `base`. The land queue rewrites and
 * squashes, so landed work keeps no ancestry link to the base and `base..tip` still lists it. Comparing each touched path's
 * content is the sound test: a path the base later changed again, or a range with no net change to compare, stays pending.
 */
export const jjContentReachedBase = Effect.fn('jj content reached base')(function* (
  jj: Jj,
  options: { readonly cwd: string; readonly base: string; readonly tip: string; readonly ignoreWorkingCopy: boolean },
) {
  const run = { cwd: options.cwd, ignoreWorkingCopy: options.ignoreWorkingCopy }
  const touched = FileChanges.exactFromJjSummary(
    yield* jj.text(['diff', '--summary', '--from', `fork_point((${options.base}) | (${options.tip}))`, '--to', options.tip], run),
  ).flatMap(change => (change.previousPath === null ? [change.path] : [change.path, change.previousPath]))
  if (touched.length === 0) return false
  const differing = yield* jj.text(['diff', '--summary', '--from', options.base, '--to', options.tip, ...touched.map(exactFile)], run)

  return differing.length === 0
})

/**
 * The revisions among `revisions` that `base` already holds under a new commit id, by change id: the land queue rebases
 * what it lands, so the originals stay above the base. The rule is the History view's Hide landed: a non-empty revision
 * whose first description line a revision of `::base` carries.
 */
export const jjLandedCopies = Effect.fn('jj landed copies')(function* (
  jj: Jj,
  options: { readonly cwd: string; readonly base: string; readonly revisions: ReadonlyArray<Revision>; readonly ignoreWorkingCopy: boolean },
) {
  const candidates = options.revisions.filter(revision => !revision.empty && revision.description.trim() !== '')
  const subjects = [...new Set(candidates.map(revision => revision.description.trim()))]
  if (subjects.length === 0) return new Set<string>()
  const revset = `::(${options.base}) & (${subjects.map(subject => `subject(exact:${JSON.stringify(subject)})`).join(' | ')})`
  const onBase = new Set(
    (yield* jj.text(['log', '--no-graph', '-r', revset, '-T', 'description.first_line() ++ "\\n"'], {
      cwd: options.cwd,
      ignoreWorkingCopy: options.ignoreWorkingCopy,
    }))
      .split('\n')
      .map(line => line.trim()),
  )

  return new Set(candidates.filter(revision => onBase.has(revision.description.trim())).map(revision => revision.changeId))
})

/**
 * The jj implementation of the workspace VCS seam: each verb is one scripted `jj` command over the repository, with the
 * working-copy snapshot taken where a read has to see edits no command recorded yet.
 */
export const jjVcsBackend = (jj: Jj): VcsBackend => ({
  vcs: 'jj',
  status: repo => jj.text(['status'], { cwd: repo.cwd }),
  diff: repo => jj.text(['diff', '--git', '--from', repo.base, '--to', '@'], { cwd: repo.cwd }),
  snapshot: ({ cwd, message }) =>
    Effect.gen(function* () {
      const [current] = yield* jj.log('@', { cwd })

      if (current === undefined)
        return yield* new WorkspaceRevisionMissing({
          message: `jj log -r @ returned no revision for the existing workspace ${cwd}`,
          hint: 'Run `jj st` in that workspace and fix the revision its `@` names, then retry.',
        })
      // The change id survives the describe, so the described revision is exactly what was just recorded.
      yield* jj.text(['describe', '-m', message], { cwd })
      yield* jj.text(['new'], { cwd })

      return { changeId: current.changeId, description: message }
    }),
  log: (repo, options) => jj.log(`(${repo.base})..@`, { cwd: repo.cwd, ignoreWorkingCopy: options?.ignoreWorkingCopy === true }),
  landedCopies: (repo, revisions, options) =>
    jjLandedCopies(jj, { cwd: repo.cwd, base: repo.base, revisions, ignoreWorkingCopy: options?.ignoreWorkingCopy === true }),
  reachedBase: (repo, options) =>
    jjContentReachedBase(jj, { cwd: repo.cwd, base: repo.base, tip: '@', ignoreWorkingCopy: options?.ignoreWorkingCopy === true }),
  revision: ({ cwd }) =>
    Effect.map(jj.text(['log', '--no-graph', '-r', '@', '-T', String.raw`change_id ++ "\t" ++ commit_id`], { cwd }), line => {
      const [changeId = '', commitId = ''] = line.split('\t')

      return { changeId, commitId }
    }),
  changedFiles: (repo, options) =>
    Effect.map(
      jj.text(['diff', '--summary', '--from', repo.base, '--to', '@'], { cwd: repo.cwd, ignoreWorkingCopy: options?.ignoreWorkingCopy === true }),
      output => FileChanges.fromJjSummary(output).map(file => ({ ...file, additions: null, deletions: null })),
    ),
  exactChangedFiles: ({ cwd }, from) => Effect.map(jj.text(['diff', '--summary', '--from', from, '--to', '@'], { cwd }), FileChanges.exactFromJjSummary),
  trackedFiles: ({ project }) =>
    Effect.gen(function* () {
      const root = yield* jj.root({ cwd: project })
      const listed = yield* jj.files('@', { cwd: project, maxOutputBytes: fileListLimit })

      if (listed[0]?.startsWith(truncatedListing))
        return yield* Effect.fail(
          new WorkspaceIoFailure({
            path: project,
            message: '`jj file list` prints more tracked paths than the plugin reads, so it cannot tell a tracked file from an untracked one',
            hint: `The recipe's copy rules cannot be checked in ${root} while the listing is cut short. Remove \`copy\` from the workspace recipe (or narrow it) and call workspaces.create again, or run \`jj file list -r @\` there to see the whole list.`,
          }),
        )

      return { root, tracked: new Set(listed) }
    }),
})
