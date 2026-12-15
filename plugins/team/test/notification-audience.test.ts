import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, withInvocation } from '@notrecode/kernel/invocation'
import { human } from '@notrecode/kernel-test/invocation'
import { type NotificationRecipient, notificationsAudience, type RouteRequest } from '@notrecode/runtime-contracts/notifications'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Stream } from 'effect'
import { type SignedRoster, teamCreate } from '../src/contracts.ts'
import { TeamAudience, teamAudienceLimit } from '../src/notification-audience.ts'
import { makeTeamKernel, services, undecidedAudience } from './harness.ts'

const request = (audience: RouteRequest['audience']): RouteRequest => ({
  audience,
  kind: 'team.comment',
  severity: 'ready',
  subject: { kind: 'thread', id: 't1' },
})

/** The same human on three installations: the owner (an admin) and a plain member twice, under two dids. */
const roster: SignedRoster = {
  roster: {
    team: 'notre://did:key:owner/team/1',
    name: 'Acme app',
    repoKey: 'github.com/acme/app',
    version: 3,
    issuedAt: 10,
    members: [
      { installation: 'did:key:aaa', url: 'http://127.0.0.1:1', participant: 'alice', name: 'alice', role: 'admin', joinedAt: 1 },
      { installation: 'did:key:bbb', url: 'http://127.0.0.1:2', participant: 'bob', name: 'bob', role: 'member', joinedAt: 2 },
      // The same participant id on another installation is a different recipient to the dispatcher.
      { installation: 'did:key:ccc', url: 'http://127.0.0.1:3', participant: 'bob', name: 'bob', role: 'member', joinedAt: 3 },
    ],
  },
  signature: 'signed',
}

const recipients = (options: { readonly verified: boolean; readonly role?: 'admin' | 'member' }): ReadonlyArray<NotificationRecipient> =>
  TeamAudience.recipients({ signed: roster, verified: options.verified, role: options.role })

/** Runs one process and fails the test when it exits non-zero, so setup failures name the command. */
const run = (cwd: string, command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd, stdin: 'ignore' }))
        const stdout = yield* Stream.decodeText(handle.stdout).pipe(Stream.mkString)

        return { stdout, exitCode: Number(yield* handle.exitCode) }
      }),
    )
    if (result.exitCode !== 0) return yield* Effect.die(new Error(`${command} ${args.join(' ')}: ${result.stdout}`))

    return result.stdout
  })

describe('team notification audience', () => {
  it('a verified roster reaches every member installation and the participant that joined there', () => {
    assert.deepStrictEqual(recipients({ verified: true }), [
      { id: 'alice', kind: 'human', installation: 'did:key:aaa' },
      { id: 'bob', kind: 'human', installation: 'did:key:bbb' },
      { id: 'bob', kind: 'human', installation: 'did:key:ccc' },
    ])
  })

  it('a role narrows the audience to the members holding it', () => {
    assert.deepStrictEqual(recipients({ verified: true, role: 'admin' }), [{ id: 'alice', kind: 'human', installation: 'did:key:aaa' }])
    assert.deepStrictEqual(
      recipients({ verified: true, role: 'member' }).map(member => member.installation),
      ['did:key:bbb', 'did:key:ccc'],
    )
  })

  it('a roster that does not verify reaches nobody: an unsigned list of people is not a team', () => {
    assert.deepStrictEqual(recipients({ verified: false }), [])
  })

  it('a fan-out wider than the installation routes is refused, not truncated', () => {
    const at = (count: number) => Array.from({ length: count }, (): NotificationRecipient => ({ id: 'p', kind: 'human', installation: 'did:key:x' }))
    assert.isFalse(TeamAudience.overflow(at(teamAudienceLimit)))
    assert.isTrue(TeamAudience.overflow(at(teamAudienceLimit + 1)))
  })

  // Real roster: the team plugin signs this installation's created team with its own key, so verification is real.
  it.live(
    'a created team resolves its owner through the operation, and an unknown team, a foreign audience or a transport caller is refused',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { kernel, did } = yield* makeTeamKernel({ extraPlugins: [undecidedAudience] })
        const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-team-audience-' })
        yield* run(project, 'git', ['init'])
        yield* run(project, 'git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'])
        const owner = withInvocation(human('root', { correlationId: 'team-audience' }))
        const created = yield* kernel.invoke(teamCreate, { project, name: 'Acme app' }).pipe(owner)

        const resolved = yield* kernel.invoke(notificationsAudience, request({ _tag: 'Team', team: created.roster.team })).pipe(owner)
        assert.deepStrictEqual(
          resolved.map(member => member.id),
          ['root'],
        )
        assert.deepStrictEqual(
          resolved.map(member => member.installation),
          [did],
        )
        // The owner's role is admin, so asking for a plain member resolves to nobody here.
        const members = yield* Effect.flip(
          kernel.invoke(notificationsAudience, request({ _tag: 'Team', team: created.roster.team, role: 'member' })).pipe(owner),
        )
        if (members._tag !== 'NotificationAudienceUnsupported') return assert.fail('expected an unsupported audience')
        assert.include(members.message, 'member to notify')

        const unknown = yield* Effect.flip(kernel.invoke(notificationsAudience, request({ _tag: 'Team', team: 'notre://did:key:nobody/team/9' })).pipe(owner))
        if (unknown._tag !== 'NotificationAudienceUnsupported') return assert.fail('expected an unsupported audience')
        assert.include(unknown.message, 'no team notre://did:key:nobody/team/9 on this installation')

        const foreign = yield* Effect.flip(kernel.invoke(notificationsAudience, request({ _tag: 'Owner' })).pipe(owner))
        if (foreign._tag !== 'NotificationAudienceUnsupported') return assert.fail('expected an unsupported audience')
        assert.include(foreign.message, 'no loaded plugin decides the Owner audience', 'the team plugin passes it on to membership')

        const transport = yield* Effect.flip(
          kernel
            .invoke(notificationsAudience, request({ _tag: 'Team', team: created.roster.team }))
            .pipe(owner, Effect.provideService(CallerGrant, new Set(['notifications.audience']))),
        )
        if (transport._tag !== 'NotificationAudienceUnsupported') return assert.fail('expected an unsupported audience')
        assert.include(transport.message, 'transport caller')
      }).pipe(Effect.provide(services)),
    { timeout: 30_000 },
  )
})
