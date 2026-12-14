import { Effect } from 'effect'
import { WorkspaceIoFailure, WorkspaceRevisionMissing } from './contracts.ts'
import { FileChanges } from './file-changes.ts'
import { fileListLimit } from './ignored-files.ts'
import type { Jj } from './jj.ts'
import { truncatedListing, type VcsBackend } from './vcs-backend.ts'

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
