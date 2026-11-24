import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { workspaceJjPlugin } from '@maocode/workspace-jj'
import { workspacesCreate } from '@maocode/workspace-jj/contracts'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { reviewsAccept, reviewsComment, reviewsGet, reviewsList } from '../src/index.ts'
import { scratch, session, startThread, untilState } from './harness.ts'

const jjEnvironment = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

/** Runs `jj` in `cwd` and returns its stdout (the same `jj` the plugin spawns). */
const jj = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* ChildProcess.make('jj', args, { cwd, env: jjEnvironment, extendEnv: true, stdin: 'ignore' })
      const [exitCode, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' })
      if (Number(exitCode) !== 0) return yield* Effect.die(`jj ${args.join(' ')} exited ${exitCode}`)
      return stdout
    }),
  ).pipe(Effect.provide(NodeServices.layer))

/** A repository with a `main` bookmark holding README.md and an empty working copy on top. */
const initRepo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-reviews-repo-' })
  yield* jj(root, ['git', 'init'])
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj(root, ['describe', '-m', 'base'])
  yield* jj(root, ['bookmark', 'create', 'main', '-r', '@'])
  yield* jj(root, ['new'])
  return root
})

describe('review gates on a JJ thread workspace', () => {
  it.live(
    'the review shows the workspace diff with line anchors; accepting with integrate lands the work on main',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const repo = yield* initRepo
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            reviews: { mode: 'human' },
            plugins: [workspaceJjPlugin({ environment: jjEnvironment })],
            turns: [{ toolCalls: [{ name: 'fs_write', params: { path: 'feature.txt', content: 'first\nsecond\n' } }] }, { text: ['added feature.txt'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* startThread('add feature.txt')
            yield* kernel.invoke(workspacesCreate, { thread: threadId, project: repo })
            const held = yield* kernel.invoke(agentRun, { threadId, wait: true })
            assert.strictEqual(held.state, 'waiting')
            yield* untilState(held.runId, 'waiting')

            const [summary] = yield* kernel.invoke(reviewsList, { threadId, status: 'pending' })
            const review = yield* kernel.invoke(reviewsGet, { reviewId: summary?.id ?? '' })
            assert.strictEqual(review.changes.source, 'jj')
            const file = review.changes.files.find(entry => entry.path === 'feature.txt')
            assert.strictEqual(file?.status, 'added')
            assert.deepStrictEqual(
              file?.hunks.flatMap(hunk => hunk.lines.map(line => [line.kind, line.newLine, line.text])),
              [
                ['add', 1, 'first'],
                ['add', 2, 'second'],
              ],
            )

            const comment = yield* kernel.invoke(reviewsComment, { reviewId: review.id, file: 'feature.txt', line: 2, body: 'rename' })
            assert.strictEqual(comment.line, 2)
            const offLine = yield* Effect.flip(kernel.invoke(reviewsComment, { reviewId: review.id, file: 'feature.txt', line: 9, body: 'x' }))
            assert.strictEqual(offLine._tag, 'ReviewInvalid', 'a comment needs a line the diff shows')

            const accepted = yield* kernel.invoke(reviewsAccept, { reviewId: review.id, integrate: true })
            assert.isTrue(accepted.integration?.baseAdvanced, accepted.integration?.note ?? 'no note')
            yield* untilState(held.runId, 'completed')
            assert.strictEqual((yield* jj(repo, ['file', 'show', '-r', 'main', 'feature.txt'])).trim(), 'first\nsecond')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Spawns jj a dozen times (init, workspace add, diff, rebase); each spawn is ~50-200 ms on this machine.
    20_000,
  )
})
