import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import type { CheckDefinition } from '@notrecode/project-checks/contracts'
import { Effect, FileSystem, Path, Schedule, Schema, Stream, Tracer } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type IntegrationEntry, IntegrationSourcePinConflict, integrationsEnqueue, integrationsList, isSettled } from '../src/contracts.ts'
import { asThread, boot, database, gateTracer, initRepo, jj, platform, preparedThread } from './harness.ts'

/**
 * A landing is decided on a candidate a person reviewed, so the queue pins the source it was asked to land: the full
 * commit id the thread's working copy was at when the review happened. The pin is compared against the working copy
 * itself, freshly, right before the stack rewrites that unit — a unit whose source moved is parked there, without a gate
 * and without a push — and a target that can only be landed locally never reports a landing onto a configured remote.
 */
const gitEnvironment = {
  GIT_AUTHOR_NAME: 'Notrecode Test',
  GIT_AUTHOR_EMAIL: 'test@notrecode.local',
  GIT_COMMITTER_NAME: 'Notrecode Test',
  GIT_COMMITTER_EMAIL: 'test@notrecode.local',
  GIT_ALLOW_PROTOCOL: 'file',
}

/** `git <args>` in `cwd`: this suite sets the remote side up and reads it back, which jj cannot do on a bare repository. */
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

/** The full commit id a working copy is at: what a person reads and pins as the reviewed source. */
const sourceOf = (command: string, path: string) => jj(command, ['log', '--no-graph', '-r', '@', '-T', 'commit_id'], path)

/** The commit `main` points at in the project repository. */
const localBase = (command: string, root: string) => jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root)

/** The first line of every description the base carries, newest first: what the target ended up holding. */
const titles = (command: string, root: string) =>
  Effect.map(
    jj(command, ['log', '--no-graph', '-r', '::main', '-T', 'description.first_line() ++ "\n"'], root),
    log =>
      new Set(
        log
          .split('\n')
          .map(line => line.trim())
          .filter(line => line.length > 0),
      ),
  )

/** Every ref a bare remote carries, as `refname` to the commit it points at. */
const remoteRefs = (remote: string, root: string) =>
  Effect.gen(function* () {
    const listed = yield* git(['--git-dir', remote, 'for-each-ref', '--format=%(refname) %(objectname)'], root)

    const refs = new Map<string, string>()
    for (const line of listed.split('\n')) {
      const [name, commit] = line.trim().split(' ')
      if (name !== undefined && name.length > 0 && commit !== undefined) refs.set(name, commit)
    }
    return refs
  })

/** A project repository whose `main` is already on a bare remote it names `origin`. */
const repoWithRemote = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { root, command } = yield* initRepo
  const remote = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-remote-' }), 'remote.git')
  yield* fs.makeDirectory(remote, { recursive: true })
  yield* git(['init', '--bare', remote], root)
  yield* jj(command, ['git', 'remote', 'add', 'origin', remote], root)
  yield* jj(command, ['git', 'push', '--remote', 'origin', '--bookmark', 'main'], root)

  return { root, command, remote }
})

/**
 * A plain git project with a bare remote: a target no stack can hold, whose branch has no scratch bookmark to stack on.
 * Its three refs are what a landing must leave alone when the queue refuses instead of landing locally.
 */
const gitProjectWithRemote = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-git-project-' })
  // A thread workspace defaults to the sibling `<root>-threads`, which the scoped temporary directory does not cover.
  yield* Effect.addFinalizer(() => fs.remove(`${root}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
  const remote = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-git-remote-' }), 'remote.git')
  yield* fs.makeDirectory(remote, { recursive: true })
  yield* git(['init', '--bare', remote], root)
  yield* git(['init'], root)
  // The landing queue reads its own address from the repository, without this test's environment.
  yield* git(['config', 'user.name', 'Notrecode Test'], root)
  yield* git(['config', 'user.email', 'test@notrecode.local'], root)
  yield* git(['symbolic-ref', 'HEAD', 'refs/heads/main'], root)
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* git(['add', 'README.md'], root)
  yield* git(['commit', '-m', 'base'], root)
  yield* git(['remote', 'add', 'origin', remote], root)
  yield* git(['push', 'origin', 'main'], root)

  return { root, remote }
})

/** A commit the base can move to without rewriting anything: described on top of `from`, then left beside it. */
const moveCommit = (command: string, root: string, from: string, message: string) =>
  Effect.gen(function* () {
    yield* jj(command, ['new', from, '-m', message], root)
    const change = yield* jj(command, ['log', '--no-graph', '-r', '@', '-T', 'change_id.shortest(12)'], root)
    yield* jj(command, ['new'], root)

    return change.trim()
  })

/** A declared check that moves `main` onto `change` on its first run only: the base moves between the stack and the landing. */
const movesBaseOnce = (input: { readonly marker: string; readonly change: string }): CheckDefinition => ({
  id: 'move-main',
  command: '/bin/sh',
  args: ['-c', 'test -f "$1" || { jj --no-pager --ignore-working-copy bookmark set main -r "$2" && touch "$1"; }', 'move-main', input.marker, input.change],
})

/** Waits on the rows themselves until every entry of `threads` settled: the boot recovery is a fiber, not a sleep. */
const untilSettled = (kernel: KernelShape, threads: ReadonlyArray<string>) =>
  kernel.invoke(integrationsList, {}).pipe(
    Effect.flatMap(entries => {
      const mine = entries.filter(entry => threads.includes(entry.thread))
      return mine.length >= threads.length && mine.every(entry => isSettled(entry.status)) ? Effect.succeed(mine) : Effect.fail('still in flight' as const)
    }),
    Effect.retry({ schedule: Schedule.spaced('25 millis'), times: 600 }),
  )

/** The entry a thread settled, whatever id the queue minted for it. */
const entryOf = (entries: ReadonlyArray<IntegrationEntry>, thread: string) => entries.find(entry => entry.thread === thread)

describe('integration queue (reviewed source pin)', () => {
  it.live(
    'a pinned source that moved before the claim parks without a gate or a push, and a clean pinned sibling still lands',
    () => {
      const gates = gateTracer()
      return Effect.gen(function* () {
        const { root, command, remote } = yield* repoWithRemote
        const filename = yield* database
        const declared = [
          { id: 'has-clean', command: '/bin/sh', args: ['-c', 'if test -e unowned.txt; then echo "the stale unit reached the gate"; exit 1; fi'] },
        ]
        // A paused queue: the entries are recorded and nothing claims them, so the source can move between the review
        // and the claim exactly the way it does when a person edits a workspace after asking for a landing.
        const prepared = yield* Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* boot({ filename, paused: true })
            const stale = yield* preparedThread(kernel, { root, title: 'stale', file: 'stale.txt', content: 'stale\n', message: 'adds stale.txt' })
            const clean = yield* preparedThread(kernel, { root, title: 'clean', file: 'clean.txt', content: 'clean\n', message: 'adds clean.txt' })
            yield* kernel
              .invoke(integrationsEnqueue, { thread: stale.id, expectedSourceCommit: yield* sourceOf(command, stale.workspace) })
              .pipe(withInvocation(asThread(stale.id)))
            yield* kernel
              .invoke(integrationsEnqueue, { thread: clean.id, expectedSourceCommit: yield* sourceOf(command, clean.workspace) })
              .pipe(withInvocation(asThread(clean.id)))
            // An edit nobody reviewed, in a file the thread does not own, after the pin was taken and before the claim.
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            yield* fs.writeFileString(path.join(stale.workspace, 'unowned.txt'), 'edited after review\n')

            return { stale, clean }
          }).pipe(Effect.provide(platform)),
        )
        const kernel = yield* boot({ filename, declared, remote: { name: 'origin' } })
        const settled = yield* untilSettled(kernel, [prepared.stale.id, prepared.clean.id])

        const stale = entryOf(settled, prepared.stale.id)
        const clean = entryOf(settled, prepared.clean.id)
        assert.strictEqual(clean?.status, 'landed', `the entry whose source still matched landed: ${clean?.note ?? ''}`)
        assert.strictEqual(stale?.status, 'refused', `the entry whose source moved parked: ${stale?.note ?? ''}`)
        assert.include(stale?.note ?? '', 'expected source', 'the parked entry says its reviewed source moved')
        assert.include(
          stale?.note ?? '',
          `notre integrations enqueue ${prepared.stale.id} --expected-source-commit`,
          'and names the command that pins the new one',
        )
        assert.deepStrictEqual(gates.gates(), [{ batch: 1, depth: 0 }], 'the gate saw the clean unit only: a stale member is never gated')
        // Nothing of the stale unit reached the target, locally or on the remote.
        const landed = yield* titles(command, root)
        assert.include([...landed], 'adds clean.txt', 'the clean sibling landed')
        assert.notInclude([...landed], 'adds stale.txt', 'the stale unit was never stacked onto the base')
        assert.strictEqual(
          yield* git(['--git-dir', remote, 'rev-parse', 'main'], root),
          yield* localBase(command, root),
          'the publication carried the clean landing only',
        )
        assert.notInclude(
          yield* git(['--git-dir', remote, 'log', '--format=%s', 'main'], root).pipe(Effect.map(log => log.split('\n').map(line => line.trim()))),
          'adds stale.txt',
          'the stale unit never reached the remote',
        )
        // The review fence survives: the row still names the commit that was reviewed, never the one found later.
        assert.notStrictEqual(
          stale?.expectedSourceCommit,
          yield* sourceOf(command, prepared.stale.workspace),
          'the pin is never refreshed from the live workspace',
        )
      }).pipe(Effect.provide(platform), Effect.provideService(Tracer.Tracer, gates.tracer))
    },
    120_000,
  )

  it.live(
    'the pin outlives the queue process, and a duplicate enqueue that names another commit is refused',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const filename = yield* database
        const reviewed = yield* Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* boot({ filename, paused: true })
            const thread = yield* preparedThread(kernel, { root, title: 'pinned', file: 'pinned.txt', content: 'pinned\n', message: 'adds pinned.txt' })
            const source = yield* sourceOf(command, thread.workspace)
            const first = yield* kernel
              .invoke(integrationsEnqueue, { thread: thread.id, expectedSourceCommit: source })
              .pipe(withInvocation(asThread(thread.id)))
            // The same thread and the same pin is the entry already queued, not a second one.
            const again = yield* kernel
              .invoke(integrationsEnqueue, { thread: thread.id, expectedSourceCommit: source })
              .pipe(withInvocation(asThread(thread.id)))

            assert.strictEqual(again.id, first.id, 'a duplicate enqueue with the same pin returns the entry already queued')
            return { thread, source }
          }).pipe(Effect.provide(platform)),
        )
        // A boot of its own reads what the previous process wrote: the pin is on the row, not in memory.
        const reread = yield* Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* boot({ filename, paused: true })
            const rows = yield* kernel.invoke(integrationsList, { thread: reviewed.thread.id })
            const refused = yield* Effect.result(
              kernel
                .invoke(integrationsEnqueue, {
                  thread: reviewed.thread.id,
                  expectedSourceCommit: 'ffffffffffffffffffffffffffffffffffffffff',
                })
                .pipe(withInvocation(asThread(reviewed.thread.id))),
            )

            return { rows, refused }
          }).pipe(Effect.provide(platform)),
        )
        assert.strictEqual(reread.rows[0]?.expectedSourceCommit, reviewed.source, 'the reviewed commit is still on the row after a restart')
        assert.strictEqual(reread.refused._tag, 'Failure', 'a duplicate that names another commit cannot ride the queued entry')
        const refusal = reread.refused._tag === 'Failure' ? reread.refused.failure : undefined
        assert.isTrue(Schema.is(IntegrationSourcePinConflict)(refusal), 'it is refused as a source pin conflict, not silently replaced')
        assert.include(
          Schema.is(IntegrationSourcePinConflict)(refusal) ? refusal.hint : '',
          'notre integrations list',
          'the refusal says how to see the entry it collided with',
        )
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a retry that finds its own source rewritten asks for a fresh review instead of landing it',
    () => {
      const gates = gateTracer()
      return Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const filename = yield* database
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Two commits the base can move to: one before the first stack, one during that stack's gate.
        const first = yield* moveCommit(command, root, 'main', 'chore: move the base once')
        // On top of `first`, so the base moves forward twice: the gate can move it again during the first landing.
        const second = yield* moveCommit(command, root, first, 'chore: move the base twice')
        const marker = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pinned-retry-' }), 'moved-once')
        const pinned = yield* Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* boot({ filename, paused: true })
            const thread = yield* preparedThread(kernel, { root, title: 'pinned', file: 'pinned.txt', content: 'pinned\n', message: 'adds pinned.txt' })
            const source = yield* sourceOf(command, thread.workspace)
            yield* kernel.invoke(integrationsEnqueue, { thread: thread.id, expectedSourceCommit: source }).pipe(withInvocation(asThread(thread.id)))
            // The base moves before the first stack: that stack rebases the unit onto it, which rewrites the very source
            // the review pinned. A landing is a candidate, and a rewrite is no longer the candidate a person read.
            yield* jj(command, ['bookmark', 'set', 'main', '-r', first], root)

            return { thread, source }
          }).pipe(Effect.provide(platform)),
        )
        const kernel = yield* boot({ filename, declared: [movesBaseOnce({ marker, change: second })] })
        const settled = yield* untilSettled(kernel, [pinned.thread.id])

        const entry = entryOf(settled, pinned.thread.id)

        assert.strictEqual(entry?.attempts, 2, 'the base that moved under the landing requeued the entry once')
        assert.strictEqual(entry?.status, 'refused', `the retry parks instead of landing the rewritten source: ${entry?.note ?? ''}`)
        assert.include(entry?.note ?? '', 'expected source', 'the parked entry says its reviewed source moved')
        assert.strictEqual(entry?.expectedSourceCommit, pinned.source, 'the pin is still the commit a person reviewed, never the rewritten one')
        assert.strictEqual(gates.gates().length, 1, 'the retry never reached a gate: a stale source is not checked')
        assert.notInclude([...(yield* titles(command, root))], 'adds pinned.txt', 'the rewritten revision never reached the base')
      }).pipe(Effect.provide(platform), Effect.provideService(Tracer.Tracer, gates.tracer))
    },
    120_000,
  )

  it.live(
    'a target no stack can hold is refused under remote.push before the local-only fallback moves anything',
    () => {
      const gates = gateTracer()
      return Effect.gen(function* () {
        const { root, remote } = yield* gitProjectWithRemote
        const refsBefore = yield* remoteRefs(remote, root)
        const localBefore = yield* git(['rev-parse', 'main'], root)
        const filename = yield* database
        const declared = [{ id: 'has-git-file', command: '/bin/sh', args: ['-c', 'test -f git.txt'] }]
        const thread = yield* Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* boot({ filename, paused: true })
            const prepared = yield* preparedThread(kernel, { root, title: 'git lands', file: 'git.txt', content: 'git\n', message: 'adds git.txt' })
            yield* kernel.invoke(integrationsEnqueue, { thread: prepared.id }).pipe(withInvocation(asThread(prepared.id)))

            return prepared
          }).pipe(Effect.provide(platform)),
        )
        const kernel = yield* boot({ filename, declared, remote: { name: 'origin' } })
        const settled = yield* untilSettled(kernel, [thread.id])

        const entry = entryOf(settled, thread.id)
        assert.strictEqual(entry?.status, 'refused', `a target only the local fallback could land is refused under remote.push: ${entry?.note ?? ''}`)
        assert.include(entry?.note ?? '', 'remote.push', 'the refusal names the setting that made the local fallback unacceptable')
        assert.include(entry?.note ?? '', `notre workspaces integrate ${thread.id}`, 'and the command that lands it once a person publishes it')
        assert.deepStrictEqual(gates.gates(), [], 'no gate ran for a landing that cannot be published')
        assert.strictEqual(yield* git(['rev-parse', 'main'], root), localBefore, 'the local branch did not move')
        assert.deepStrictEqual(yield* remoteRefs(remote, root), refsBefore, 'and neither did any ref of the remote')
      }).pipe(Effect.provide(platform), Effect.provideService(Tracer.Tracer, gates.tracer))
    },
    60_000,
  )
})
