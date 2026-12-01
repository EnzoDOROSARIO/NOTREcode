import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import { Effect, Fiber, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { integrationsEnqueue } from '../src/contracts.ts'
import { asThread, boot, collect, database, initRepo, jj, platform, preparedThread } from './harness.ts'

/**
 * `integration-queue.remote`: the queue is a landing onto a base a team shares, so the base it stacks on comes from the
 * remote and what it landed goes back to it. Green here means the bare repository the project pushes to carries the
 * landed commit, and that a landing on top of a remote that moved rewrites nothing by force.
 */
const gitEnvironment = {
  GIT_AUTHOR_NAME: 'Maocode Test',
  GIT_AUTHOR_EMAIL: 'test@maocode.local',
  GIT_COMMITTER_NAME: 'Maocode Test',
  GIT_COMMITTER_EMAIL: 'test@maocode.local',
  GIT_ALLOW_PROTOCOL: 'file',
}

/** `git <args>` in `cwd`: this suite reads and moves the remote side, git has no `--no-pager --color never` to pass. */
const git = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, env: gitEnvironment, extendEnv: true }))
        const [exitCode, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 2 })
        if (Number(exitCode) !== 0) return yield* Effect.die(new Error(`git ${args.join(' ')} exited ${Number(exitCode)}: ${stdout}`))
        return stdout.trim()
      }),
    )
  })

/** A project repository whose `main` is already on a bare remote it names `origin`. */
const repoWithRemote = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { root, command } = yield* initRepo
  const remote = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-remote-' }), 'remote.git')
  yield* fs.makeDirectory(remote, { recursive: true })
  yield* git(['init', '--bare', remote], root)
  yield* jj(command, ['git', 'remote', 'add', 'origin', remote], root)
  yield* jj(command, ['git', 'push', '--remote', 'origin', '--bookmark', 'main'], root)
  return { root, command, remote }
})

/** The commit `main` points at in the project repository. */
const localBase = (command: string, root: string) => jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root)

describe('integration queue (remote base)', () => {
  it.live(
    'a landed batch is pushed to the remote base',
    () =>
      Effect.gen(function* () {
        const { root, command, remote } = yield* repoWithRemote
        const kernel = yield* boot({ filename: yield* database, remote: { name: 'origin' } })
        const thread = yield* preparedThread(kernel, { root, title: 'adds r', file: 'r.txt', content: 'r\n', message: 'adds r.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'landed', 'the entry landed')
        assert.strictEqual(yield* git(['--git-dir', remote, 'rev-parse', 'main'], root), yield* localBase(command, root), 'the remote base carries the landing')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a remote that moved first is fetched and the landing goes on top of it',
    () =>
      Effect.gen(function* () {
        const { root, remote } = yield* repoWithRemote
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Another person pushed to the base after this project last fetched: the landing has to go on top of that.
        const other = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-other-' }), 'other')
        yield* git(['clone', '--branch', 'main', remote, other], root)
        yield* fs.writeFileString(path.join(other, 'other.txt'), 'other\n')
        yield* git(['add', 'other.txt'], other)
        yield* git(['commit', '-m', 'remote moved'], other)
        yield* git(['push', 'origin', 'HEAD:main'], other)

        const kernel = yield* boot({ filename: yield* database, remote: { name: 'origin' } })
        const thread = yield* preparedThread(kernel, { root, title: 'adds r', file: 'r.txt', content: 'r\n', message: 'adds r.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        assert.strictEqual([...outcome.latest.values()][0]?.status, 'landed', 'the entry landed on the moved base')
        const subjects = (yield* git(['--git-dir', remote, 'log', '--format=%s', 'main'], root)).split('\n').map(line => line.trim())
        assert.includeMembers(subjects, ['adds r.txt', 'remote moved'], 'both the landing and the pushed change are on the remote base')
        assert.strictEqual(subjects[0], 'adds r.txt', 'the landing sits on top of what the remote already had')
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})
