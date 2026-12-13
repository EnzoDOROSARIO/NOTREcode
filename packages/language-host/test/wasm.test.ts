import { assert, describe, it } from '@effect/vitest'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { Effect, FileSystem } from 'effect'
import { assembleWasm } from '../examples/wasm/build.ts'
import { exampleSpec, noGrant, outcomeOf, platform, serve, tagOf } from './harness.ts'

const text = (grant = noGrant) => exampleSpec({ id: 'wasm-text', version: '1.0.0', kind: 'wasm', directory: 'wasm', entry: ['text.wasm'], grant })

describe('WASM plugins (Extism)', () => {
  it.effect('the checked-in text.wasm is assembled from text.wat (run `node packages/language-host/examples/wasm/build.ts`)', () =>
    Effect.gen(function* () {
      const built = yield* assembleWasm
      const checkedIn = yield* FileSystem.FileSystem.use(fs => fs.readFile(built.file))
      assert.deepStrictEqual([...checkedIn], [...built.bytes])
    }).pipe(Effect.provide(platform)),
  )

  it.effect('a module defines typed, exposed operations and serves them', () =>
    Effect.gen(function* () {
      const { kernel } = yield* serve(yield* text())
      assert.deepStrictEqual(yield* kernel.invokeEncoded('text.shout', { text: 'hello "wasm" \\n é' }), { text: 'HELLO "WASM" \\N é' })
      const exposed = yield* kernel.invoke(toolsExposed, {})
      assert.deepStrictEqual(
        exposed.map(entry => (entry._tag === 'Tool' ? `${entry.operation} ${entry.title}` : entry._tag)),
        ['text.shout Shout', 'wasm.whoami Who am I'],
      )
      const invalid = outcomeOf(yield* Effect.exit(kernel.invokeEncoded('text.shout', { words: 1 })))
      assert.strictEqual(tagOf(invalid), 'InvalidInput')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('the only way out of the module is a granted kernel callback; a refusal fails the call with the hint', () =>
    Effect.gen(function* () {
      const granted = yield* serve(yield* text({ ...noGrant, operations: ['demo.name'] }))
      assert.strictEqual(yield* granted.kernel.invokeEncoded('wasm.whoami', {}), 'Ada')
      const refused = yield* serve(yield* text())
      const outcome = outcomeOf(yield* Effect.exit(refused.kernel.invokeEncoded('wasm.whoami', {})))
      assert.strictEqual(tagOf(outcome), 'OperationDenied', JSON.stringify(outcome))
      assert.include(outcome._tag === 'Failure' ? outcome.hint : '', 'capabilities.access.operations')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect(
    'in a worker thread the module waits on asynchronous kernel callbacks',
    () =>
      Effect.gen(function* () {
        const { kernel } = yield* serve(yield* text({ ...noGrant, operations: ['demo.name'] }), { wasm: { thread: 'worker' } })
        assert.strictEqual(yield* kernel.invokeEncoded('wasm.whoami', {}), 'Ada')
        assert.deepStrictEqual(yield* kernel.invokeEncoded('text.shout', { text: 'abc' }), { text: 'ABC' })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Starting a worker thread and compiling the module in it takes a few hundred milliseconds.
    10_000,
  )
})
