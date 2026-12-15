import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { peersAsk } from '@notrecode/federation/contracts'
import { startInstallation } from '@notrecode/federation/node'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { Effect, Exit, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { teamCreate, teamDemote, teamInvite, teamJoin, teamList, teamPeerAdmin, teamPromote, teamRemove } from '../src/contracts.ts'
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
        const stdout = yield* Stream.decodeText(handle.stdout).pipe(Stream.mkString)
        const exitCode = yield* handle.exitCode

        return { stdout, exitCode: Number(exitCode) }
      }),
    )
    assert.strictEqual(result.exitCode, 0, `${command} ${args.join(' ')}: ${result.stdout}`)
  })

/**
 * Three independent installations (own sqlite file, own Ed25519 key, own loopback port) and one repository whose `origin`
 * is the shared repo identity. `a` owns the team; `b` and `c` join it with a code.
 */
const installations = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix })
    const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const c = yield* startInstallation({ databasePath: path.join(directory, 'c.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const project = path.join(directory, 'app')
    yield* fs.makeDirectory(project, { recursive: true })
    yield* run(project, 'git', ['init'])
    yield* run(project, 'git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'])
    const owner = yield* a.participant('root')
    const bob = yield* b.participant('bob')
    const carol = yield* c.participant('carol')

    return { a, b, c, project, owner, bob, carol }
  })

describe('team admins act through the owner', () => {
  // Three installations bind a loopback port and sign every request with Ed25519 keys, and the test makes seven roster
  // round trips: well above the 2 s default.
  it.live(
    'an admin of a joined installation invites, promotes and removes through the owner, and stops doing so once demoted',
    () =>
      Effect.gen(function* () {
        const world = yield* installations('notrecode-team-admin-')
        const created = yield* world.a.kernel.invoke(teamCreate, { project: world.project }).pipe(as(world.owner))
        const team = created.roster.team
        const first = yield* world.a.kernel.invoke(teamInvite, { team }).pipe(as(world.owner))
        yield* world.b.kernel.invoke(teamJoin, { url: world.a.url, code: first.code, name: 'bob' }).pipe(as(world.bob))

        // b promoted to admin mints an invite c uses: the action travels to the owner, which holds and signs the roster.
        const promoted = yield* world.a.kernel.invoke(teamPromote, { team, member: world.b.did }).pipe(as(world.owner))
        assert.strictEqual(promoted.roster.version, 3)
        const minted = yield* world.b.kernel.invoke(teamInvite, { team }).pipe(as(world.bob))
        assert.isAtLeast(minted.expiresAt, 1)
        const joined = yield* world.c.kernel.invoke(teamJoin, { url: world.a.url, code: minted.code, name: 'carol' }).pipe(as(world.carol))
        assert.strictEqual(joined.roster.version, 4)
        assert.isTrue(
          joined.roster.members.some(member => member.installation === world.c.did),
          'the code an admin minted through the owner joins',
        )

        // A plain member is refused by the owner, never applied, and asking the owner directly is refused the same way.
        const memberInvite = yield* Effect.exit(world.c.kernel.invoke(teamInvite, { team }).pipe(as(world.carol)))
        assert.isTrue(Exit.isFailure(memberInvite), 'a member cannot mint an invite')
        assert.include(JSON.stringify(memberInvite), 'forbidden')
        assert.include(JSON.stringify(memberInvite), 'not an admin')
        const direct = yield* Effect.exit(
          world.c.kernel.invoke(peersAsk, { url: world.a.url, operation: teamPeerAdmin.id, input: { team, action: 'invite', input: {} } }),
        )
        assert.isTrue(Exit.isFailure(direct), 'the owner checks the caller’s role in its own roster, not in the caller’s copy')
        assert.include(JSON.stringify(direct), 'not an admin')

        // Promotion and removal travel the same way, and the re-signed roster comes back so the next call starts from it.
        const raised = yield* world.b.kernel.invoke(teamPromote, { team, member: world.c.did }).pipe(as(world.bob))
        assert.strictEqual(raised.roster.version, 5)
        const kept = yield* world.b.kernel.invoke(teamList, {}).pipe(as(world.bob))
        assert.strictEqual(kept[0]?.signed.roster.version, 5, 'the roster the owner signed is kept on the admin’s installation')
        assert.isTrue(kept[0]?.verified, 'and it verifies against the owner key')

        const dropped = yield* world.b.kernel.invoke(teamRemove, { team, member: world.c.did, confirm: true }).pipe(as(world.bob))
        assert.strictEqual(dropped.roster.version, 6)
        assert.deepStrictEqual(dropped.roster.members.map(member => member.installation).sort(), [world.a.did, world.b.did].sort())

        // b demoted: its next invite is refused by the owner, which is where the role is decided.
        yield* world.a.kernel.invoke(teamDemote, { team, member: world.b.did }).pipe(as(world.owner))
        const demoted = yield* Effect.exit(world.b.kernel.invoke(teamInvite, { team }).pipe(as(world.bob)))
        assert.isTrue(Exit.isFailure(demoted), 'a demoted admin mints nothing')
        assert.include(JSON.stringify(demoted), 'forbidden')
        assert.include(JSON.stringify(demoted), 'not an admin')
        const stillJoins = yield* world.a.kernel.invoke(teamInvite, { team }).pipe(as(world.owner))
        assert.strictEqual(stillJoins.team, team, 'the owner still mints invites itself')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
