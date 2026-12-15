import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { startInstallation } from '@notrecode/federation/node'
import { makeMembersPlugin } from '@notrecode/members'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { threadsCreate } from '@notrecode/threads/contracts'
import { ConfigProvider, Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { teamCreate, teamFeed, teamVisibility } from '../src/contracts.ts'
import { teamPlugin } from '../src/plugin.ts'

/** The home this kernel is told it runs in: never the one the test process happens to have. */
const kernelHome = '/tmp/notrecode-redaction-home'

/** Runs an operation as one participant: the shape `withInvocation` takes, so a Participant is never an Invocation. */
const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `test-${participant.id.slice(-6)}` })

/** Runs one process and fails the test when it exits non-zero, so a setup failure names the command. */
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

describe('team feed redaction', () => {
  /**
   * A title is free text a person typed, so the feed redacts it with the rules of the kernel that serves it. The home a
   * rule replaces comes from that kernel's own config, never from the process the server happens to share with another
   * installation: two kernels in one process keep their own homes.
   */
  it.live(
    'redacts a title with the home its own kernel is configured with, never the process one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-team-redaction-' })
        const started = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [makeMembersPlugin(), teamPlugin] })
        // A team is keyed by a repository: a plain git project with a remote is what `team.create` reads the key from.
        const project = path.join(directory, 'app')
        yield* fs.makeDirectory(project, { recursive: true })
        yield* run(project, 'git', ['init'])
        yield* run(project, 'git', ['remote', 'add', 'origin', 'git@github.com:acme/app.git'])

        const owner = yield* started.participant('root')
        const created = yield* started.kernel.invoke(teamCreate, { project, name: 'Acme app' }).pipe(as(owner))
        const thread = yield* started.kernel.invoke(threadsCreate, { title: `plan in ${kernelHome}/a`, project }).pipe(as(owner))
        yield* started.kernel.invoke(teamVisibility, { team: created.roster.team, thread: thread.id, level: 'team' }).pipe(as(owner))

        const feed = yield* started.kernel.invoke(teamFeed, {}).pipe(as(owner))
        const row = feed.rows.find(each => each.thread.endsWith(`/thread/${thread.id}`))
        assert.isDefined(row, 'the thread this installation hosts is in its own feed')
        assert.strictEqual(row?.title, 'plan in ~/a')
      }).pipe(
        Effect.scoped,
        // The platform layer provides its own provider from the environment: this one is layered over it, so the kernel's
        // config is the one its redactor reads.
        Effect.provide(NodeServices.layer),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: kernelHome }))),
      ),
    30_000,
  )
})
