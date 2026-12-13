import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, FileSystem, Path, Queue, Ref, Stream } from 'effect'
import { type FleetExecEvent, fleetExec, fleetRun } from '../src/contracts.ts'
import { live, makeWorkspace, startCluster, waitForEmptyRunDirectories } from './cluster.ts'

/**
 * Writes `a.txt`, says so, then waits for the caller to release it and reads the file back: the turn is still running
 * while the second run of the same snapshot happens, and what it reads afterwards is what that run left behind.
 */
const turnScript = [
  "const fs = require('fs')",
  "fs.writeFileSync('a.txt', 'edited')",
  "console.log('written')",
  'const pause = new Int32Array(new SharedArrayBuffer(4))',
  'while (!fs.existsSync(process.env.RELEASE)) Atomics.wait(pause, 0, 0, 20)',
  "console.log(fs.readFileSync('a.txt', 'utf8'))",
].join('\n')

describe('fleet stream isolation', () => {
  // 15 s: a real worker over a loopback WebSocket and two real `node` processes, one of them held until the test
  // releases it.
  it.live(
    "a second run of a snapshot neither sees nor reverts a streamed run's edits",
    () =>
      live(
        Effect.gen(function* () {
          // Two slots: the streamed turn and the second run are concurrent, which is the isolation this case proves. A
          // one-slot worker would now refuse the second call at admission instead of running it.
          const cluster = yield* startCluster({ workers: 1, slots: 2 })
          const workspace = yield* makeWorkspace([])
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* fs.writeFileString(path.join(workspace.root, 'a.txt'), 'base')
          // Outside every run directory: the turn polls for its own name, so nothing else creates it.
          const releaseDirectory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-release-' })
          const releasePath = path.join(releaseDirectory, 'release')
          const seen = yield* Ref.make<ReadonlyArray<FleetExecEvent>>([])
          const events = yield* Queue.unbounded<FleetExecEvent>()
          const consuming = yield* Effect.forkScoped(
            Stream.runForEach(
              cluster.kernel.stream(fleetExec, {
                workerId: 'worker-1',
                workspace: workspace.root,
                binary: process.execPath,
                args: ['-e', turnScript],
                env: { RELEASE: releasePath },
                timeoutMs: 10_000,
              }),
              event =>
                Effect.andThen(
                  Ref.update(seen, current => [...current, event]),
                  Queue.offer(events, event),
                ),
            ),
          )
          // The turn's edit is on disk before the second run starts, so anything it loses is that run's doing.
          const written = yield* Effect.gen(function* () {
            while (true) {
              const event = yield* Queue.take(events)
              if (event._tag === 'Stdout' && event.text.includes('written')) return
            }
          }).pipe(Effect.timeout('10 seconds'))
          assert.strictEqual(written, undefined, 'the turn reported its edit')

          const ran = yield* cluster.kernel.invoke(fleetRun, {
            command: 'cat a.txt',
            workspace: workspace.root,
            workerId: 'worker-1',
            placement: 'remote',
          })
          assert.strictEqual(ran.result.stdout.trim(), 'base', 'the command ran in its own copy of the snapshot, not the turn')

          yield* fs.writeFileString(releasePath, 'go')
          yield* Fiber.join(consuming)

          const collected = yield* Ref.get(seen)
          const stdout = collected.flatMap(event => (event._tag === 'Stdout' ? [event.text] : [])).join('')
          assert.strictEqual(stdout.trim(), ['written', 'edited'].join('\n'), 'the turn read back its own edit, not the base it started from')
          const applied = collected.filter(event => event._tag === 'Applied')
          assert.deepStrictEqual(
            applied.map(event => (event._tag === 'Applied' ? event.changed : -1)),
            [1],
            'exactly the turn edit comes back',
          )
          assert.strictEqual(yield* fs.readFileString(path.join(workspace.root, 'a.txt')), 'edited')
          yield* waitForEmptyRunDirectories(path.join(cluster.homes, 'worker-1', 'runs'))
        }),
      ),
    15_000,
  )
})
