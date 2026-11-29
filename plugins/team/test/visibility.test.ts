import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Installation, startInstallation } from '@maocode/federation/node'
import { type Participant, withInvocation } from '@maocode/kernel'
import { threadsCreate } from '@maocode/threads/contracts'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { threadsAccess } from '../../members/src/contracts.ts'
import { makeMembersPlugin } from '../../members/src/plugin.ts'
import { teamCreate, teamInvite, teamJoin, teamVisibility } from '../src/contracts.ts'
import { teamPlugin } from '../src/plugin.ts'
import { Visibility } from '../src/visibility.ts'

/** The three threads of the project `repo`, and the rows a person set on them. */
const project = '/work/app'
const rows = [
  { scope: 'project', key: project, level: 'team' },
  { scope: 'thread', key: 'steerable-one', level: 'steerable' },
  { scope: 'thread', key: 'private-one', level: 'private' },
] as const

describe('team visibility', () => {
  it('lets a thread’s own row win over its project, and defaults to private', () => {
    assert.strictEqual(Visibility.resolve({ thread: 'inherits', project, rows }), 'team')
    assert.strictEqual(Visibility.resolve({ thread: 'steerable-one', project, rows }), 'steerable')
    assert.strictEqual(Visibility.resolve({ thread: 'private-one', project, rows }), 'private')
    // No project row and no thread row: private, never public.
    assert.strictEqual(Visibility.resolve({ thread: 'anywhere', project: '/work/other', rows }), 'private')
    // A thread with no project still takes its own row.
    assert.strictEqual(Visibility.resolve({ thread: 'steerable-one', project: null, rows }), 'steerable')
    assert.strictEqual(Visibility.resolve({ thread: 'loose', project: null, rows }), 'private')
  })

  it('hides only private threads from a teammate', () => {
    assert.isFalse(Visibility.visible('private'))
    assert.isTrue(Visibility.visible('team'))
    assert.isTrue(Visibility.visible('steerable'))
  })

  it('names the rights of each level, and approving a run never rides one', () => {
    assert.deepStrictEqual(Visibility.rights('private'), [])
    assert.deepStrictEqual(Visibility.rights('team'), ['read'])
    assert.deepStrictEqual(Visibility.rights('steerable'), ['read', 'queue', 'steer'])
    for (const level of ['private', 'team', 'steerable'] as const) {
      assert.notInclude(Visibility.rights(level), 'approve', `${level} must never let a teammate approve a run`)
      assert.notInclude(Visibility.rights(level), 'manage')
    }
  })

  it('reads a share back as the level its rights carry', () => {
    assert.strictEqual(Visibility.levelOf([]), 'private')
    assert.strictEqual(Visibility.levelOf(['messages.list']), 'team')
    assert.strictEqual(Visibility.levelOf(['messages.list', 'messages.watch', 'messages.send']), 'steerable')
    assert.strictEqual(Visibility.levelOf(['messages.send']), 'steerable')
  })
})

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

/** Runs an operation as one participant: the shape `withInvocation` takes, so a Participant is never passed as an Invocation. */
const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `test-${participant.id.slice(-6)}` })

/**
 * Two installations on loopback, each with its own key and sqlite file, in one repository. The owner installation hosts the
 * team and the members plugin: a level it sets is a share it issues through `threads.share`, never a grant of its own.
 */
const installations = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix })
    const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
    const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite'), plugins: [teamPlugin] })
    const project = path.join(directory, 'app')
    yield* fs.makeDirectory(project, { recursive: true })
    yield* run(project, 'git', ['init'])
    yield* run(project, 'git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'])
    const owner = yield* a.participant('root')
    const bob = yield* b.participant('bob')
    const created = yield* a.kernel.invoke(teamCreate, { project, name: 'Acme app' }).pipe(as(owner))
    const invited = yield* a.kernel.invoke(teamInvite, { team: created.roster.team }).pipe(as(owner))
    yield* b.kernel.invoke(teamJoin, { url: a.url, code: invited.code, name: 'bob' }).pipe(as(bob))
    return { a, b, owner, bob, team: created.roster.team, project }
  })

/** The rights one participant holds on a thread here, as `threads.access` answers them. */
const rightsOf = (options: { readonly a: Installation; readonly owner: Participant; readonly thread: string; readonly participant: string }) =>
  Effect.gen(function* () {
    const access = yield* options.a.kernel.invoke(threadsAccess, { thread: options.thread }).pipe(as(options.owner))
    return access.grants.find(grant => grant.participant === options.participant)?.rights ?? []
  })

describe('team visibility issues members shares', () => {
  // Two installations each bind a loopback port and sign every request with Ed25519 keys: above the 2 s default.
  it.live(
    'a steerable thread shares read, queue and steer with the teammate, a team thread only read, and private revokes both',
    () =>
      Effect.gen(function* () {
        const world = yield* installations('maocode-team-shares-')
        const shared = yield* world.a.kernel.invoke(threadsCreate, { title: 'Team plan', project: world.project }).pipe(as(world.owner))
        const steered = yield* world.a.kernel.invoke(threadsCreate, { title: 'Steerable plan', project: world.project }).pipe(as(world.owner))

        yield* world.a.kernel.invoke(teamVisibility, { team: world.team, thread: shared.id, level: 'team' }).pipe(as(world.owner))
        yield* world.a.kernel.invoke(teamVisibility, { team: world.team, thread: steered.id, level: 'steerable' }).pipe(as(world.owner))

        assert.deepStrictEqual(
          yield* rightsOf({ ...world, thread: steered.id, participant: world.bob.id }),
          ['read', 'queue', 'steer'],
          'a steerable level is the read, queue and steer preset shared with the teammate',
        )
        assert.deepStrictEqual(yield* rightsOf({ ...world, thread: shared.id, participant: world.bob.id }), ['read'])
        assert.deepStrictEqual(
          yield* rightsOf({ ...world, thread: shared.id, participant: world.owner.id }),
          [],
          'the owner installation gives itself no share: the thread is its own',
        )

        // A downgrade narrows the share, and private revokes it: the teammate's next call is refused by the same rows.
        yield* world.a.kernel.invoke(teamVisibility, { team: world.team, thread: steered.id, level: 'team' }).pipe(as(world.owner))
        assert.deepStrictEqual(yield* rightsOf({ ...world, thread: steered.id, participant: world.bob.id }), ['read'])
        yield* world.a.kernel.invoke(teamVisibility, { team: world.team, thread: shared.id, level: 'private' }).pipe(as(world.owner))
        assert.deepStrictEqual(yield* rightsOf({ ...world, thread: shared.id, participant: world.bob.id }), [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
