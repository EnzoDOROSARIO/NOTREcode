import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { startInstallation } from '@notrecode/federation/node'
import type { Participant } from '@notrecode/kernel/invocation'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { Effect, Exit, FileSystem, Path, Result, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { teamCreate, teamJoin, teamLink, teamList } from '../src/contracts.ts'
import { TeamLink } from '../src/link.ts'
import { teamPlugin } from '../src/plugin.ts'

/** Runs an operation as one participant: the shape `withInvocation` takes, so a Participant is never passed as an Invocation. */
const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `test-${participant.id.slice(-6)}` })

/** Runs one process and fails the test when it exits non-zero, so setup failures name the command. */
const run = (cwd: string, command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd, stdin: 'ignore' }))
        // Drain stdout before waiting on the exit code: a full pipe would block the child.
        const stdout = yield* Stream.decodeText(handle.stdout).pipe(Stream.mkString)
        const exitCode = yield* handle.exitCode

        return { stdout, exitCode: Number(exitCode) }
      }),
    )
    assert.strictEqual(result.exitCode, 0, `${command} ${args.join(' ')}: ${result.stdout}`)
  })

/** A project repository whose `origin` remote is the shared repository identity a team is keyed by. */
const repo = (directory: string, remote: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const project = path.join(directory, `app-${remote.slice(remote.lastIndexOf('/') + 1, remote.lastIndexOf('.'))}`)
    yield* fs.makeDirectory(project, { recursive: true })
    yield* run(project, 'git', ['init'])
    yield* run(project, 'git', ['remote', 'add', 'origin', remote])

    return project
  })

/**
 * Two independent installations (own sqlite file, own Ed25519 key, own loopback port) and two repositories: one team per
 * repository, so the same owner can hold an open team and an invite-only one in one test.
 */
const installations = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix })
    const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const open = yield* repo(directory, 'git@github.com:acme/open.git')
    const invited = yield* repo(directory, 'git@github.com:acme/invited.git')
    const owner = yield* a.participant('root')
    const bob = yield* b.participant('bob')

    return { a, b, open, invited, owner, bob }
  })

describe('joining a team by link', () => {
  // Two installations bind loopback ports and sign every request with Ed25519 keys: above the 2 s default under load.
  it.live(
    'an open team takes a link holder in with no code, and the joiner verifies the roster itself',
    () =>
      Effect.gen(function* () {
        const { a, b, open, owner, bob } = yield* installations('notrecode-team-link-open-')

        const created = yield* a.kernel.invoke(teamCreate, { project: open, name: 'Acme open', joinPolicy: 'open' }).pipe(as(owner))
        const linked = yield* a.kernel.invoke(teamLink, { team: created.roster.team }).pipe(as(owner))
        assert.strictEqual(linked.link, `${created.roster.team}?at=${a.url}`, 'the link names the owning installation')
        assert.strictEqual(linked.url, a.url)

        const joined = yield* b.kernel.invoke(teamJoin, { link: linked.link, name: 'bob' }).pipe(as(bob))
        assert.strictEqual(joined.roster.version, 2)
        assert.deepStrictEqual(joined.roster.members.map(member => member.installation).sort(), [a.did, b.did].sort())

        const theirs = yield* b.kernel.invoke(teamList, {}).pipe(as(bob))
        assert.lengthOf(theirs, 1)
        assert.isTrue(theirs[0]?.verified, 'the member verifies the owner signature itself')
        assert.isFalse(theirs[0]?.own)

        // A link is not a code: the same link joins a second installation just as well, once, per installation.
        const again = yield* Effect.exit(b.kernel.invoke(teamJoin, { link: linked.link }).pipe(as(bob)))
        assert.isTrue(Exit.isFailure(again))
        assert.include(JSON.stringify(again), 'forbidden')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'an invite-only team refuses a link holder and names the command that mints a code',
    () =>
      Effect.gen(function* () {
        const { a, b, invited, owner, bob } = yield* installations('notrecode-team-link-invite-')

        const created = yield* a.kernel.invoke(teamCreate, { project: invited }).pipe(as(owner))
        const linked = yield* a.kernel.invoke(teamLink, { team: created.roster.team }).pipe(as(owner))

        const refused = yield* Effect.exit(b.kernel.invoke(teamJoin, { link: linked.link }).pipe(as(bob)))
        assert.isTrue(Exit.isFailure(refused))
        assert.include(JSON.stringify(refused), 'forbidden')
        assert.include(JSON.stringify(refused), 'notre team invite', 'the refusal carries the command that unblocks it')
        assert.lengthOf(yield* b.kernel.invoke(teamList, {}).pipe(as(bob)), 0, 'the joiner stored no roster')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'a link that names no team, or a url without a code, is invalid before anything is sent',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-team-link-invalid-' })
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
        const alice = yield* a.participant('alice')

        const notATeam = yield* Effect.exit(a.kernel.invoke(teamJoin, { link: 'https://example.com/team/abc' }).pipe(as(alice)))
        assert.isTrue(Exit.isFailure(notATeam))
        assert.include(JSON.stringify(notATeam), 'invalid')

        const noUrl = yield* Effect.exit(a.kernel.invoke(teamJoin, { link: 'notre://did:key:z6MkFakey/team/abc' }).pipe(as(alice)))
        assert.isTrue(Exit.isFailure(noUrl), 'a link with no owner url reaches nobody, so it is refused before the call')

        const both = yield* Effect.exit(a.kernel.invoke(teamJoin, { url: a.url, code: 'mt_x', link: 'notre://did:key:z6MkFakey/team/abc' }).pipe(as(alice)))
        assert.isTrue(Exit.isFailure(both), 'exactly one of a link or a url with a code')

        const neither = yield* Effect.exit(a.kernel.invoke(teamJoin, {}).pipe(as(alice)))
        assert.isTrue(Exit.isFailure(neither))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})

describe('a team link', () => {
  const team = 'notre://z6MkFooBar/team/2a3b4c'
  const url = 'http://127.0.0.1:7341'

  it('round-trips the team and the address it reaches, and refuses the shapes that name one of them only', () => {
    const parsed = TeamLink.parse(TeamLink.format({ team, url }))
    assert.deepStrictEqual(Result.getOrThrow(parsed), { team, url })
    assert.strictEqual(TeamLink.format({ team, url }), `${team}?at=${url}`)

    // Whitespace from a copy-paste is not a broken link; a missing half is.
    assert.strictEqual(Result.getOrThrow(TeamLink.parse(`  ${team}?at=${url}  `)).team, team)
    for (const broken of [team, `${team}?at=`, `${team}?at=not a url`, `notre://z6MkFooBar/thread/2a3b4c?at=${url}`, 'https://example.com/team/2a3b4c']) {
      const refused = TeamLink.parse(broken)
      assert.isTrue(Result.isFailure(refused), broken)
      assert.strictEqual(Result.getOrThrow(Result.flip(refused)).reason, 'invalid', broken)
    }
  })
})
