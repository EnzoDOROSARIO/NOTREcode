import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { threadsCreate } from '@notrecode/threads/contracts'
import { workspacesCreate, workspacesSnapshot } from '@notrecode/workspace-jj/contracts'
import { Effect, Fiber, FileSystem, Path } from 'effect'
import { integrationsEnqueue } from '../src/contracts.ts'
import { asThread, boot, collect, database, initRepo, jj, platform } from './harness.ts'

/**
 * A thread with a workspace branched from `root` and one file written but never snapshotted: the working copy it lands
 * commits changes nothing else and carries no description, which is what the executor's own landing looks like.
 */
const undescribedThread = (kernel: KernelShape, input: { readonly root: string; readonly title: string; readonly file: string; readonly content: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const thread = yield* kernel.invoke(threadsCreate, { title: input.title })
    const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project: input.root }).pipe(withInvocation(asThread(thread.id)))
    yield* fs.writeFileString(path.join(workspace.path, input.file), input.content)

    return { id: thread.id, workspace: workspace.path }
  })

/**
 * A thread with a workspace branched from `root` whose commits are snapshotted one after another, each under its own
 * description: the shape a person or an executor's sequence of commits leaves behind.
 */
const describedThread = (
  kernel: KernelShape,
  input: { readonly root: string; readonly title: string; readonly commits: ReadonlyArray<{ readonly file: string; readonly message: string }> },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const thread = yield* kernel.invoke(threadsCreate, { title: input.title })
    const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project: input.root }).pipe(withInvocation(asThread(thread.id)))
    yield* Effect.forEach(
      input.commits,
      commit =>
        Effect.gen(function* () {
          yield* fs.writeFileString(path.join(workspace.path, commit.file), `${commit.file}\n`)
          yield* kernel.invoke(workspacesSnapshot, { thread: thread.id, message: commit.message }).pipe(withInvocation(asThread(thread.id)))
        }),
      { discard: true, concurrency: 1 },
    )

    return { id: thread.id, workspace: workspace.path }
  })

describe('integration queue describes a landing (real jj)', () => {
  it.live(
    'an undescribed thread lands under its title',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, batchSize: 1 })
        const thread = yield* undescribedThread(kernel, { root, title: 'feat: lands under its title', file: 't.txt', content: 't\n' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'landed')
        assert.strictEqual(entry?.description, 'feat: lands under its title')
        const landed = yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'description.first_line()'], root)
        assert.strictEqual(landed, 'feat: lands under its title')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a given description wins over the title',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, batchSize: 1 })
        const thread = yield* undescribedThread(kernel, { root, title: 'feat: the title', file: 't.txt', content: 't\n' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id, description: 'fix: given words' }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'landed')
        assert.strictEqual(entry?.description, 'fix: given words')
        const landed = yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'description.first_line()'], root)
        assert.strictEqual(landed, 'fix: given words')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    "each commit keeps the description the thread wrote, not the thread's title",
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, batchSize: 1 })
        const thread = yield* describedThread(kernel, {
          root,
          title: 'the thread title, which is not a commit subject',
          commits: [
            { file: 'a.txt', message: 'feat: the first commit\n\nwhy the first commit exists' },
            { file: 'b.txt', message: 'fix: the second commit\n\nwhy the second commit exists' },
          ],
        })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'landed')
        // `::main` newest first: the thread's own commits, exactly as the thread described them, then the base.
        const subjects = yield* jj(command, ['log', '--no-graph', '-r', '::main', '-T', 'description.first_line() ++ "\\n"'], root)
        assert.deepEqual(
          subjects
            .split('\n')
            .map(line => line.trim())
            .filter(line => line.length > 0),
          ['fix: the second commit', 'feat: the first commit', 'base'],
        )
        const descriptions = yield* jj(command, ['log', '--no-graph', '-r', '::main', '-T', 'description ++ "\\n"'], root)
        for (const message of ['feat: the first commit\n\nwhy the first commit exists', 'fix: the second commit\n\nwhy the second commit exists'])
          assert.ok(descriptions.includes(message), `${message} did not survive the landing: ${descriptions}`)
        assert.ok(!descriptions.includes('the thread title, which is not a commit subject'), 'the thread title named a commit that described itself')
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})
