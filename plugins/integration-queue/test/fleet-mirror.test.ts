import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { makeLandingMirror } from '../src/landing-mirror.ts'

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-mirror-' })
  const runner = path.join(root, 'runner')
  const state = path.join(root, 'state')
  const standby = path.join(root, 'standby')
  yield* fs.makeDirectory(runner)
  const mirror = yield* makeLandingMirror({ state })

  return { fs, path, runner, state, standby, mirror }
})

describe('fleet state mirror', () => {
  it.live('heals a missing failover map without exporting gate logs', () =>
    Effect.gen(function* () {
      const { fs, path, runner, state, standby, mirror } = yield* fixture
      yield* fs.makeDirectory(path.join(runner, 'test-map', 'unit'), { recursive: true })
      yield* fs.writeFileString(path.join(runner, 'test-map', 'unit', 'a'), 'closure')
      yield* fs.makeDirectory(path.join(runner, 'gate-logs'))
      yield* fs.writeFileString(path.join(runner, 'gate-logs', 'one'), 'output')
      yield* fs.writeFileString(path.join(runner, 'ledger.tsv'), 'private')
      yield* fs.symlink(path.join(runner, 'ledger.tsv'), path.join(runner, 'test-map', 'linked'))
      const files = ['known-reds.txt', 'flakes.txt', 'gates.jsonl']
      for (const file of files) yield* fs.writeFileString(path.join(runner, file), file)
      yield* mirror.pull(runner)
      assert.strictEqual(yield* fs.readFileString(path.join(state, 'gate-logs', 'one')), 'output')
      assert.isFalse(yield* fs.exists(path.join(state, 'ledger.tsv')))
      assert.isFalse(yield* fs.exists(path.join(state, 'test-map', 'linked')))
      yield* fs.remove(path.join(runner, 'flakes.txt'))
      yield* fs.makeDirectory(standby)
      yield* fs.writeFileString(path.join(standby, 'known-reds.txt'), 'stale')
      yield* fs.writeFileString(path.join(standby, 'local'), 'keep')
      yield* mirror.pull(runner)
      yield* mirror.seed(standby)
      assert.strictEqual(yield* fs.readFileString(path.join(standby, 'test-map', 'unit', 'a')), 'closure')
      for (const file of files) assert.strictEqual(yield* fs.readFileString(path.join(standby, file)), file)
      assert.isFalse(yield* fs.exists(path.join(standby, 'gate-logs')))
      assert.strictEqual(yield* fs.readFileString(path.join(standby, 'local')), 'keep')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('releases the lane permit after a failed transfer and never writes through a directory link', () =>
    Effect.gen(function* () {
      const { fs, path, runner, state, standby, mirror } = yield* fixture
      yield* fs.makeDirectory(path.join(runner, 'test-map'))
      yield* fs.writeFileString(path.join(runner, 'test-map', 'a'), 'new')
      yield* fs.makeDirectory(state)
      yield* fs.makeDirectory(standby)
      yield* fs.symlink(standby, path.join(state, 'test-map'))
      yield* Effect.flip(mirror.pull(runner))
      assert.isFalse(yield* fs.exists(path.join(standby, 'a')))
      yield* fs.remove(path.join(state, 'test-map'))
      yield* mirror.pull(runner)
      assert.strictEqual(yield* fs.readFileString(path.join(state, 'test-map', 'a')), 'new')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
