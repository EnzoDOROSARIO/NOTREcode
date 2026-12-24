/**
 * What the context column's Changes card costs per ask on a workspace nobody touched: `workspaces.changes`, which the
 * column calls every 30 s and after every tool call.
 *
 *   node verification/bench/recompute/workspace-changes.ts [asks=20] [writers=0] [files=0]
 *
 * One jj repository with `files` tracked files and one thread workspace with an edited file, on the workspace plugin's
 * own test kernel; the first ask is not timed. Each writer is another workspace of the repository in which one `jj`
 * command after the other records a change, as the agents of other threads do. Prints the median and slowest wall time
 * per ask and what it started: processes, those that record the working copy (they wait for the lock every workspace of
 * the repository shares) and the reads of the changed files (none when the kept answer is used). JSON line, no timing assertion.
 */
import { Effect, FileSystem, Layer, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { workspacesChanges, workspacesCreate } from '../../../plugins/workspace/src/contracts.ts'
import { initRepo, services, workspaceKernel } from '../../../plugins/workspace/test/harness.ts'

const asks = Number(process.argv[2] ?? 20)
const writers = Number(process.argv[3] ?? 0)
const files = Number(process.argv[4] ?? 0)
const spawned = { processes: 0, recordings: 0, fileReads: 0, writes: 0 }

const counting = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.map(ChildProcessSpawner.ChildProcessSpawner, spawner =>
    ChildProcessSpawner.make(command => {
      const args = command._tag === 'StandardCommand' ? command.args : []
      spawned.processes += 1
      if (!args.includes('--ignore-working-copy')) spawned.recordings += 1
      if (args.includes('diff') && args.includes('--summary')) spawned.fileReads += 1
      return spawner.spawn(command)
    }),
  ),
)

/** What the program needs, spelled out: the test kernel takes plugins with any requirement and says nothing itself. */
const program: Effect.Effect<void, unknown, Layer.Success<typeof services>> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { root, jj } = yield* initRepo
  if (files > 0) {
    yield* Effect.forEach(
      Array.from({ length: files }, (_, at) => at),
      at =>
        Effect.andThen(
          fs.makeDirectory(path.join(root, 'tree', String(at % 100)), { recursive: true }),
          fs.writeFileString(path.join(root, 'tree', String(at % 100), `${at}.txt`), `${at}\n`),
        ),
      { concurrency: 16, discard: true },
    )
    yield* jj.text(['describe', '-m', 'tree'], { cwd: root })
    yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
    yield* jj.text(['new'], { cwd: root })
  }
  const kernel = yield* workspaceKernel().pipe(Effect.provide(counting))
  const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'bench', project: root })
  yield* fs.writeFileString(path.join(workspace.path, 'edited.txt'), 'edited\n')
  yield* kernel.invoke(workspacesChanges, { thread: 'bench' })
  for (let writer = 0; writer < writers; writer++) {
    const other = yield* kernel.invoke(workspacesCreate, { thread: `writer-${writer}`, project: root })
    yield* Effect.suspend(() => jj.text(['describe', '-m', `write ${spawned.writes++}`], { cwd: other.path })).pipe(Effect.forever, Effect.forkScoped)
  }
  Object.assign(spawned, { processes: 0, recordings: 0, fileReads: 0, writes: 0 })
  const samples: Array<number> = []
  for (let ask = 0; ask < asks; ask++) {
    const start = performance.now()
    yield* kernel.invoke(workspacesChanges, { thread: 'bench' })
    samples.push(performance.now() - start)
  }
  samples.sort((left, right) => left - right)
  const round = (value: number | undefined) => Math.round((value ?? 0) * 10) / 10
  console.log(
    JSON.stringify({
      asks,
      writers,
      files,
      medianMs: round(samples[Math.floor(samples.length / 2)]),
      slowestMs: round(samples.at(-1)),
      processesPerAsk: spawned.processes / asks,
      recordingsPerAsk: spawned.recordings / asks,
      fileReadsPerAsk: spawned.fileReads / asks,
      writesPerAsk: spawned.writes / asks,
    }),
  )
}).pipe(Effect.scoped)

Effect.runPromise(program.pipe(Effect.provide(services)))
