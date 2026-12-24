#!/usr/bin/env node
/**
 * Proves the hard task set is sound before an eval spends a token on it: every task's starting files fail at least one
 * scorer, and its reference solution under `solutions/` passes all of them. The same thing
 * `plugins/evals/test/project-tasks.test.ts` does for `.notrecode/evals`, for a bench task set that is not a project's.
 *
 * `node verification/bench/evals/hard-tasks/verify.ts`
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { runEnvironment } from '../../../../plugins/evals/src/environment.ts'
import { makeScorers } from '../../../../plugins/evals/src/scorers.ts'
import { loadTaskFiles } from '../../../../plugins/evals/src/task-files.ts'

const directory = new URL('.', import.meta.url).pathname

const sh = (command: string, cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('sh', ['-c', command], { cwd, extendEnv: true, stdout: 'pipe', stderr: 'pipe' }))
      const [stdout, stderr, code] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
        { concurrency: 'unbounded' },
      )

      return { code: Number(code), output: `${stdout}${stderr}` }
    }),
  )

const verdict = (pass: boolean, reason: string) => (pass ? '' : reason === '' ? 'no reason given' : reason)

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const scored = makeScorers({ fs, path, spawner: yield* ChildProcessSpawner.ChildProcessSpawner, environment: runEnvironment(yield* Host, []) })
  // The command checks get a home of their own, as a run's do: never the person's.
  const user = yield* fs.makeTempDirectoryScoped({ prefix: 'hard-home-' })
  const judge = () => Effect.succeed({ score: 1, reason: '' })
  const loaded = yield* loadTaskFiles({ fs, path, directories: [directory] })
  if (loaded.skipped.length > 0) yield* Effect.fail(new Error(`skipped task files: ${JSON.stringify(loaded.skipped)}`))
  const failures: Array<string> = []
  yield* Effect.forEach(
    loaded.tasks,
    entry =>
      Effect.scoped(
        Effect.gen(function* () {
          const task = entry.task
          const workspace = yield* fs.makeTempDirectoryScoped({ prefix: `hard-${task.id}-` })
          for (const [file, content] of Object.entries(task.files ?? {})) {
            yield* fs.makeDirectory(path.dirname(path.join(workspace, file)), { recursive: true })
            yield* fs.writeFileString(path.join(workspace, file), content)
          }
          const before = yield* scored.score({ workspace, user, task, reply: '', judge, skillsLoaded: [] })
          const solution = yield* sh(`sh ${path.join(directory, 'solutions', `${task.id}.sh`)}`, workspace)
          if (solution.code !== 0) failures.push(`${task.id}: its reference solution failed: ${solution.output.slice(-400)}`)
          const after = yield* scored.score({ workspace, user, task, reply: '', judge, skillsLoaded: [] })
          const missedBefore = before.lines.filter(line => line.score < 1).length
          if (before.pass) failures.push(`${task.id}: the starting files already pass every scorer`)
          const missedAfter = after.lines.filter(line => line.score < 1)
          if (!after.pass)
            failures.push(
              `${task.id}: the reference solution still fails: ${missedAfter.map(line => `${line.label} (${line.score}): ${verdict(false, line.reason).slice(0, 300)}`).join(' | ')}`,
            )
          yield* Effect.sync(() =>
            console.log(
              `${before.pass || missedBefore === 0 ? '✗' : '✓'} ${task.id}: ${missedBefore} scorer(s) fail before, ${after.lines.length - after.lines.filter(line => line.score < 1).length}/${after.lines.length} pass after`,
            ),
          )
        }),
      ),
    { concurrency: 1 },
  )
  if (failures.length > 0) return yield* Effect.fail(new Error(`hard task set is unsound:\n${failures.join('\n')}`))
  yield* Effect.sync(() => console.log(`✓ ${loaded.tasks.length} hard tasks: each fails before and passes after its reference solution`))
})

program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode)), Effect.runPromise).catch(error => {
  console.error(`✗ ${error.message}`)
  process.exitCode = 1
})
