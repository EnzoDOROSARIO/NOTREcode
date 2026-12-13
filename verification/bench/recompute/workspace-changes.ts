/**
 * What the context column's Changes card costs per ask on a workspace nobody touched: `workspaces.changes`, which the
 * column calls every 30 s and after every tool call.
 *
 *   node verification/bench/recompute/workspace-changes.ts [asks=20]
 *
 * One jj repository and one thread workspace with an edited file, on the workspace plugin's own test kernel; the first
 * ask is not timed. Prints the median wall time per ask and the processes it started. JSON line, no timing assertion.
 */
import { Effect, FileSystem, Layer, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { workspacesChanges, workspacesCreate } from '../../../plugins/workspace-jj/src/contracts.ts'
import { initRepo, services, workspaceKernel } from '../../../plugins/workspace-jj/test/harness.ts'

const asks = Number(process.argv[2] ?? 20)
const spawned = { count: 0 }

const counting = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.map(ChildProcessSpawner.ChildProcessSpawner, spawner =>
    ChildProcessSpawner.make(command => {
      spawned.count += 1
      return spawner.spawn(command)
    }),
  ),
)

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { root } = yield* initRepo
  const kernel = yield* workspaceKernel().pipe(Effect.provide(counting))
  const workspace = yield* kernel.invoke(workspacesCreate, { thread: 'bench', project: root })
  yield* fs.writeFileString(path.join(workspace.path, 'edited.txt'), 'edited\n')
  yield* kernel.invoke(workspacesChanges, { thread: 'bench' })
  spawned.count = 0
  const samples: Array<number> = []
  for (let ask = 0; ask < asks; ask++) {
    const start = performance.now()
    yield* kernel.invoke(workspacesChanges, { thread: 'bench' })
    samples.push(performance.now() - start)
  }
  samples.sort((left, right) => left - right)
  console.log(
    JSON.stringify({
      asks,
      medianMs: Math.round((samples[Math.floor(samples.length / 2)] ?? 0) * 10) / 10,
      processesPerAsk: spawned.count / asks,
    }),
  )
}).pipe(Effect.scoped, Effect.provide(services))

Effect.runPromise(program)
