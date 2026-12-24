import { contribute } from '@notrecode/kernel/contribution'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { type DoctorFinding, installationDoctor } from '@notrecode/runtime-contracts/doctor'
import { Effect, type FileSystem, Option } from 'effect'
import { knownRepositories, withFinding } from './git-lock-leftovers.ts'
import type { Jj } from './jj.ts'

const setting = 'git.abandon-unreachable-commits'

/** What one repository answers: `None` when jj could not say, which is unknown and never reported as safe. */
const abandonsIn = (jj: Jj, project: string) =>
  // Asked inside the repository, so the answer is the value in effect there: its own config wins over the user's.
  jj.text(['config', 'get', setting], { cwd: project, ignoreWorkingCopy: true }).pipe(
    Effect.map(output => Option.some(output.trim() !== 'false')),
    Effect.orElseSucceed(() => Option.none<boolean>()),
  )

const fetchFinding = (answers: ReadonlyArray<{ readonly project: string; readonly abandons: Option.Option<boolean> }>): DoctorFinding => {
  const unsafe = answers.flatMap(({ project, abandons }) => (Option.contains(abandons, true) ? [project] : []))
  const unknown = answers.flatMap(({ project, abandons }) => (Option.isNone(abandons) ? [project] : []))
  if (unsafe.length > 0)
    return {
      check: 'jj-fetch',
      status: 'warn',
      summary: `a jj fetch in ${unsafe.join(', ')} drops commits whose bookmark is gone on the server, also ones a thread still needs`,
      hint: `Run \`jj config set --user ${setting} false\`. If this warning stays, the repository sets its own value: run the same command there with --repo instead of --user.`,
    }
  if (unknown.length > 0)
    return {
      check: 'jj-fetch',
      status: 'skipped',
      summary: `jj did not say whether a fetch drops commits in ${unknown.join(', ')}`,
      hint: `Run \`jj config get ${setting}\` there to see the error; it should answer false.`,
    }
  return { check: 'jj-fetch', status: 'ok', summary: 'a jj fetch drops no commits in a known repository', hint: null }
}

/**
 * jj's default drops every commit a fetch finds unreachable, so a bookmark deleted on the server takes along the work a
 * thread built on it. This only reports the setting; changing it stays the person's own command.
 */
export const jjFetchGuard = (deps: { readonly jj: Jj; readonly fs: FileSystem.FileSystem }) =>
  whenLoaded(
    contribute(installationDoctor).finalize({
      name: 'jj-fetch',
      map: report =>
        knownRepositories(deps, null).pipe(
          Effect.flatMap(({ repositories, unanswered }) =>
            Effect.map(
              Effect.forEach(repositories, ({ project }) => Effect.map(abandonsIn(deps.jj, project), abandons => ({ project, abandons })), { concurrency: 2 }),
              answers => fetchFinding([...answers, ...unanswered.map(project => ({ project, abandons: Option.none<boolean>() }))]),
            ),
          ),
          Effect.catch(() =>
            Effect.succeed<DoctorFinding>({
              check: 'jj-fetch',
              status: 'skipped',
              summary: 'the known repositories could not be read',
              hint: 'Run workspaces.list to see the error.',
            }),
          ),
          Effect.map(finding => withFinding(report, finding)),
        ),
    }),
  )
