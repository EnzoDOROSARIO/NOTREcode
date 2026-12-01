import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@maocode/kernel'
import type { CheckDefinition } from '@maocode/project-checks/contracts'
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

/**
 * A declared check that passes the tree it is given, then advances the remote base once from a second checkout, so the
 * base the gate accepted is no longer the base a landing would publish onto. It rejects any tree that already carries
 * `blocked`, which is what a stack rebuilt on the moved base looks like: the red recheck this suite asserts.
 */
const movesRemoteDuringGate = (input: { readonly marker: string; readonly checkout: string }): CheckDefinition => ({
  id: 'move-remote',
  command: '/bin/sh',
  args: [
    '-c',
    [
      'if [ -e blocked ]; then echo "the stack carries the competing change"; exit 1; fi',
      'test -e "$1" && exit 0',
      'printf "blocked\\n" > "$2/blocked"',
      'git -C "$2" add blocked',
      'git -C "$2" -c user.name="Maocode Test" -c user.email="test@maocode.local" commit -m "competing change"',
      'git -C "$2" push origin HEAD:main',
      ': > "$1"',
    ].join('\n'),
    'move-remote',
    input.marker,
    input.checkout,
  ],
})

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

  it.live(
    'a base that moved during the gate is never published unchecked',
    () =>
      Effect.gen(function* () {
        const { root, remote } = yield* repoWithRemote
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // A second checkout of the remote pushes a competing change while the gate is green: the stack the gate accepted
        // is then stacked on a base that no longer exists, so publishing it would land a tree nobody checked.
        const competing = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-competing-' }), 'competing')
        yield* git(['clone', '--branch', 'main', remote, competing], root)
        const marker = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-marker-' }), 'moved-once')
        const kernel = yield* boot({
          filename: yield* database,
          remote: { name: 'origin' },
          declared: [movesRemoteDuringGate({ marker, checkout: competing })],
        })
        const thread = yield* preparedThread(kernel, { root, title: 'adds r', file: 'r.txt', content: 'r\n', message: 'adds r.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        const subjects = (yield* git(['--git-dir', remote, 'log', '--format=%s', 'main'], root)).split('\n').map(line => line.trim())
        assert.strictEqual(subjects[0], 'competing change', 'the remote tip stays on the commit that landed there while the gate ran')
        assert.notInclude(subjects, 'adds r.txt', 'the stack the gate accepted is not on the remote: it was never checked against the new base')
        assert.notStrictEqual(entry?.status, 'landed', 'nothing was published, so nothing landed')
        assert.strictEqual(entry?.status, 'refused', 'the recheck stacks on the moved base, where the check fails: its usual refused recovery')
        assert.strictEqual(entry?.attempts, 2, 'a base that moved under the landing requeues the entry instead of publishing it')
        assert.include(entry?.note ?? '', 'move-remote failed alone', 'the red recheck carries the recovery a person acts on')
        assert.include(entry?.note ?? '', 'the stack carries the competing change', 'the recheck gated the stack on the moved base, and rejected it there')
      }).pipe(Effect.provide(platform)),
    120_000,
  )

  it.live(
    'a push the remote refuses lands nothing and says how to recover',
    () =>
      Effect.gen(function* () {
        const { root, command, remote } = yield* repoWithRemote
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const before = yield* localBase(command, root)
        // The remote is stationary and rejects the update: a locked ref is a refusal, not a race with another person.
        yield* fs.writeFileString(path.join(remote, 'refs', 'heads', 'main.lock'), '')
        const kernel = yield* boot({ filename: yield* database, remote: { name: 'origin' } })
        const thread = yield* preparedThread(kernel, { root, title: 'adds r', file: 'r.txt', content: 'r\n', message: 'adds r.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'failed', 'a landing that never reached the remote is not reported landed')
        assert.include(entry?.note ?? '', 'could not land', 'the entry says the landing failed')
        assert.include(entry?.note ?? '', 'jj git push', 'the recovery names the command that publishes it once the remote accepts')
        assert.strictEqual(yield* localBase(command, root), before, 'the local base goes back to what the gate accepted')
        assert.strictEqual(yield* git(['--git-dir', remote, 'rev-parse', 'main'], root), before, 'the remote still carries what it had')
      }).pipe(Effect.provide(platform)),
    120_000,
  )
})
