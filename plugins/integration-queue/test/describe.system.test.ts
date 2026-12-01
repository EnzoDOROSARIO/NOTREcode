import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, withInvocation } from '@maocode/kernel'
import { threadsCreate } from '@maocode/threads/contracts'
import { workspacesCreate } from '@maocode/workspace-jj/contracts'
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
})
