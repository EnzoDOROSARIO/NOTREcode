import { KeyIdentities, type KeyIdentity } from '@maocode/federation'
import { ResourceIds } from '@maocode/federation/contracts'
import { Effect, Option, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type SignedRoster, type TeamMember, type TeamRoster, TeamFailure } from './contracts.ts'
import { type Remote, Remotes, pickRemote, repoKey } from './repo-key.ts'

const sorted = (members: ReadonlyArray<TeamMember>): ReadonlyArray<TeamMember> =>
  [...members].sort(
    (left, right) => left.joinedAt - right.joinedAt || (left.installation < right.installation ? -1 : left.installation > right.installation ? 1 : 0),
  )

/** Signing and verifying a team roster: the owner signs, every member verifies against the owner key in the team id. */
export class Roster {
  /**
   * The installation that owns a team is the owner key embedded in its id: `mao://<owner key>/team/<uuid>`. So a member
   * verifies a roster without a directory or a second trust channel, and a peer cannot answer with a roster of its own.
   */
  static readonly ownerOfTeam = (team: string): string | undefined => {
    const parsed = ResourceIds.parseAny(team)
    return parsed?.kind === 'team' ? parsed.owner : undefined
  }

  /** Signs one roster version with this installation's key. Only the owning installation signs. */
  static readonly sign = (options: { readonly identity: KeyIdentity; readonly roster: TeamRoster }): Effect.Effect<SignedRoster> =>
    Effect.map(options.identity.sign({ ...options.roster, members: sorted(options.roster.members) }), signature => ({
      roster: { ...options.roster, members: sorted(options.roster.members) },
      signature,
    }))

  /** Verifies a stored or received roster: `false` covers a wrong key, a tampered roster and a malformed id. */
  static readonly verify = (options: { readonly identities: KeyIdentities['Service']; readonly signed: SignedRoster }): Effect.Effect<boolean> => {
    const owner = Roster.ownerOfTeam(options.signed.roster.team)
    if (owner === undefined) return Effect.succeed(false)
    return options.identities.verify({ did: owner, payload: options.signed.roster, signature: options.signed.signature })
  }
}

const capture = (stream: Stream.Stream<Uint8Array, { readonly message: string }>) => Stream.decodeText(stream).pipe(Stream.mkString)

const noRemote = (project: string, detail: string) =>
  new TeamFailure({
    reason: 'no-remote',
    message: `the project at ${project} has no git remote to key a team by (${detail})`,
    hint: 'Add one first: `git remote add origin git@github.com:<owner>/<repo>.git` (or `jj git remote add origin …`), then create the team again. A project without a remote cannot join a team.',
  })

const listed = <A>(
  outcome: Option.Option<{ readonly stdout: string; readonly exitCode: number }>,
  parse: (output: string) => ReadonlyArray<A>,
): ReadonlyArray<A> => {
  if (Option.isNone(outcome)) return []
  return outcome.value.exitCode === 0 ? parse(outcome.value.stdout) : []
}

/**
 * Reads the project's shared repository key: `jj git remote list` first, `git remote -v` when jj is missing or the directory
 * is not a jj repository, then the same normalisation teammates use. Spawns through Effect's `ChildProcess`, never a shell.
 */
export const readRepoKey = (options: {
  readonly project: string
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
}): Effect.Effect<string, TeamFailure> =>
  Effect.gen(function* () {
    const attempt = (command: string, args: ReadonlyArray<string>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* options.spawner.spawn(ChildProcess.make(command, args, { cwd: options.project, stdin: 'ignore', forceKillAfter: '1 second' }))
          // Drain stdout before waiting on the exit code: a full pipe would block the child.
          const stdout = yield* capture(handle.stdout)
          const exitCode = yield* handle.exitCode
          return { stdout, exitCode: Number(exitCode) }
        }),
      ).pipe(
        // A missing executable and "not a jj repository" are the expected reasons to ask git next; when neither answers,
        // the caller still gets no-remote with the project path and a recovery hint, never a silent empty key.
        Effect.option,
      )

    let remote: Remote | undefined = pickRemote(listed(yield* attempt('jj', ['git', 'remote', 'list']), Remotes.jj))
    if (remote === undefined) remote = pickRemote(listed(yield* attempt('git', ['remote', '-v']), Remotes.git))
    if (remote === undefined) return yield* noRemote(options.project, 'no remote is listed')
    const key = repoKey(remote.url)
    if (key === undefined) return yield* noRemote(options.project, `remote ${remote.name} is ${remote.url}`)
    return key
  })
