import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { IdleTime } from '@notrecode/kernel-test/idle-time'
import { Effect, Fiber, FileSystem, Layer, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type DetachedGates, LaneGate, scriptedGates } from '../src/landing-lane.ts'
import { programGates } from './program-gates.ts'

/**
 * What the lane relies on, asked of the lander's scripts (real processes) and of the in-process gates the lane's decisions
 * are tested over. The gate prints `one`, waits for the file `go`, prints `two` and exits 3.
 */
const contract = (gates: DetachedGates, root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const base = LaneGate.attachBase(path.join(root, 'gates'), '1797887482-777-1-5')
    const out = path.join(root, 'out')
    const go = path.join(root, 'go')
    const command = `LANDQ_TOKEN=t bash -c 'echo one; while [ ! -f "${go}" ]; do sleep 0.02; done; echo two; exit 3' gate l-a `
    assert.strictEqual(yield* gates.probe(base), 'gone')
    assert.strictEqual(yield* gates.follow(base, out), LaneGate.gone)

    assert.strictEqual(yield* gates.launch(base, command, out), 0)
    assert.strictEqual(yield* gates.probe(base), 'running')
    // A follow that ends (its consumer died) leaves the gate running; the next one starts from the first line again.
    yield* Fiber.interrupt(yield* Effect.forkChild(gates.follow(base, out), { startImmediately: true }))
    assert.strictEqual(yield* gates.probe(base), 'running')
    const following = yield* Effect.forkChild(gates.follow(base, out), { startImmediately: true })
    yield* fs.writeFileString(go, '')
    assert.strictEqual(yield* Fiber.join(following), 3)
    assert.strictEqual(yield* gates.probe(base), 'ended')
    assert.strictEqual(yield* gates.collect(base, out), 0)
    assert.strictEqual(yield* fs.readFileString(out), 'one\ntwo\n')
    yield* gates.clear([base])
    assert.strictEqual(yield* gates.probe(base), 'gone')
    assert.notStrictEqual(yield* gates.collect(base, out), 0)

    yield* fs.remove(go)
    assert.strictEqual(yield* gates.launch(base, command, out), 0)
    assert.isTrue(yield* gates.stop(base))
    assert.notStrictEqual(yield* gates.follow(base, out), 0)
    assert.strictEqual(yield* gates.launch(base, command, out), 0)
    assert.isTrue(yield* gates.stopAndClear([base]))
    assert.strictEqual(yield* gates.probe(base), 'gone')
  })

const scratch = Effect.flatMap(FileSystem.FileSystem, fs => fs.makeTempDirectoryScoped({ prefix: 'notrecode-detached-gates-' }))

describe.concurrent('detached gates', () => {
  it.live("the lander's scripts keep the contract", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const bash = (script: string) =>
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(ChildProcess.make('bash', ['-c', script], { stdin: 'ignore' }))
          const said = yield* Stream.mkString(Stream.decodeText(handle.stdout))

          return { said: said.trim(), ok: (yield* handle.exitCode) === 0 }
        }).pipe(Effect.scoped, Effect.orDie)
      const gates = yield* scriptedGates({
        host: { local: true, ssh: 'unused' },
        run: script => Effect.map(bash(script), ({ ok }) => ok),
        read: script => Effect.map(bash(script), ({ said }) => said),
      })
      yield* contract(gates, yield* scratch)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('the in-process gates keep the contract', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* scratch
      const gates = yield* programGates(gate =>
        Effect.gen(function* () {
          yield* gate.print('one')
          while (!(yield* fs.exists(path.join(root, 'go')))) yield* gate.wait(1)
          yield* gate.print('two')

          return 3
        }),
      )
      yield* contract(gates, root)
    }).pipe(Effect.scoped, Effect.provide(IdleTime.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  )
})
