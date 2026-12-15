import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { makeKernel } from '@notrecode/kernel/kernel'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { Effect, Schema } from 'effect'
import { keepAwakeBuiltin } from '../src/builtin.ts'
import { keepAwakeStatus } from '../src/index.ts'

/** The tool seam the mcp plugin contributes at runtime: a base `tools.exposed` the exposure finalizer adds to. */
const mcpSeam = definePlugin({
  id: 'keep-awake-test-mcp',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** The entry as the runtime loads it: its config decoded by its own Schema, then its plugins in one kernel. */
const kernelOf = (config: Schema.Json) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(keepAwakeBuiltin.config)(config)
    const plugins = yield* Effect.promise(() => keepAwakeBuiltin.load(decoded))
    return yield* makeKernel([mcpSeam, ...plugins])
  })

/**
 * The keep-awake built-in entry: on by default, holding nothing until work runs, and its status on every channel once
 * the mcp plugin is in the generation.
 */
describe('the keep-awake built-in', () => {
  it.effect('is on by default, holds nothing with no work, and exposes its status on every channel', () =>
    Effect.gen(function* () {
      assert.isTrue(keepAwakeBuiltin.enabledByDefault)
      const kernel = yield* kernelOf({})
      // Setup starts no child: an idle installation holds no assertion.
      const status = yield* kernel.invoke(keepAwakeStatus, {})
      assert.strictEqual(status.enabled, true)
      assert.strictEqual(status.inhibited, false)
      assert.deepStrictEqual(status.holders, [])

      const exposed = yield* kernel.invoke(toolsExposed, {})
      const entry = exposed.find(candidate => candidate._tag !== 'Resource' && candidate.operation === 'keepAwake.status')
      assert.deepInclude(entry, { _tag: 'Tool', title: 'Keep awake', readOnly: true, cli: { path: ['keep-awake'] } })
      assert.include(JSON.stringify(entry), '"each":"holders"', 'the CLI and palette show one row per holder')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('mode off holds nothing and says so', () =>
    Effect.gen(function* () {
      const kernel = yield* kernelOf({ mode: 'off' })
      const status = yield* kernel.invoke(keepAwakeStatus, {})
      assert.strictEqual(status.enabled, false)
      assert.strictEqual(status.inhibited, false)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a generation without the mcp plugin still loads it', () =>
    Effect.gen(function* () {
      const plugins = yield* Effect.promise(() => keepAwakeBuiltin.load({}))
      const kernel = yield* makeKernel(plugins)
      assert.strictEqual((yield* kernel.invoke(keepAwakeStatus, {})).holders.length, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
