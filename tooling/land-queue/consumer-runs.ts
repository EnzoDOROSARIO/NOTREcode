import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Array, Console, Effect, FileSystem, Path } from 'effect'
import { FanInGraph } from '../fan-in/graph.ts'

/**
 * `node tooling/land-queue/consumer-runs.ts`: every path of the checkout it sits in that the landing consumer runs, one per
 * line. That is the import closure of its entry, the queue's own tooling it spawns (every file of the two folders but their
 * tests and Markdown, which nothing spawns), and the files `pnpm install` reads. The
 * consumer's self-update drains a lane only when a new main changes one of them
 * (`plugins/integration-queue/src/landing-checkout.ts`).
 */

const entry = 'plugins/integration-queue/src/landing-ledger-main.ts'
const always = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']
const spawned = ['tooling/land-queue', 'tooling/land-line']

/** A push of a README and two test files kept lane 1 idle for 18 minutes while the folders were listed whole (2026-12-24). */
const spawnedFiles = Effect.fnUntraced(function* (root: string, folder: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const names = yield* fs.readDirectory(path.join(root, folder), { recursive: true })
  const kept = names.filter(name => !name.startsWith('test/') && !name.endsWith('.md'))
  const files = yield* Effect.filter(kept, name => Effect.map(fs.stat(path.join(root, folder, name)), info => info.type === 'File'))

  return files.map(name => `${folder}/${name}`)
})

export const consumerRuns = Effect.fn('consumer runs')(function* (root: string) {
  const runs = yield* FanInGraph.closure({ root, entries: [entry] })
  if (Array.isReadonlyArrayEmpty(runs)) return []

  const tooling = yield* Effect.forEach(spawned, folder => spawnedFiles(root, folder))

  return Array.dedupe([...always, ...tooling.flat(), ...runs]).toSorted()
})

if (import.meta.main) {
  Effect.gen(function* () {
    const path = yield* Path.Path
    const paths = yield* consumerRuns(yield* path.fromFileUrl(new URL('../..', import.meta.url)))
    yield* Console.log(paths.join('\n'))
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
}
