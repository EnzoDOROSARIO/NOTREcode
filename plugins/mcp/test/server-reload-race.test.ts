import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Option } from 'effect'
import { mcpServersAdd, mcpServersDisable, mcpServersEnable } from '../src/contracts/servers.ts'
import { mcpPlugin } from '../src/index.ts'
import { services } from './harness.ts'

/**
 * A setting saved while a server is added or switched (another plugin's change reloads the plugins) builds a new MCP
 * plugin. The add or switch began on the one before, and still answers how the server stands in the generation it loaded:
 * the server is saved, so the caller is never told it was refused. A URL nothing listens on, so no process starts.
 */

const docs = { name: 'docs', transport: { _tag: 'Http' as const, url: 'http://127.0.0.1:9/mcp' } }

/** Reloads the plugins with a new MCP plugin once, just before the next add, enable or disable saves. */
const reloadDuringSave = () => {
  const state = { kernel: Option.none<KernelShape>(), armed: false }
  const reloadOnce: Effect.Effect<void> = Effect.suspend(() => {
    if (!state.armed || Option.isNone(state.kernel)) return Effect.void
    state.armed = false
    return Effect.orDie(Effect.asVoid(state.kernel.value.reload([mcpPlugin({ connectTimeout: '1 second' }), reloader])))
  })
  const reloader = definePlugin({
    id: 'reloader',
    version: '1',
    setup: Effect.succeed([
      contribute(mcpServersAdd).prepare({ name: 'reload-first', map: input => Effect.as(reloadOnce, input) }),
      contribute(mcpServersEnable).prepare({ name: 'reload-first', map: input => Effect.as(reloadOnce, input) }),
      contribute(mcpServersDisable).prepare({ name: 'reload-first', map: input => Effect.as(reloadOnce, input) }),
    ]),
  })
  return { state, reloader }
}

describe('an MCP server saved while the plugins reload', () => {
  it.live('an add answers the server it saved, not a refusal', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { state, reloader } = reloadDuringSave()
        const kernel = yield* makeKernel([mcpPlugin({ connectTimeout: '1 second' }), reloader])
        state.kernel = Option.some(kernel)
        state.armed = true

        const added = yield* kernel.invoke(mcpServersAdd, { server: docs })
        assert.isFalse(state.armed, 'the plugins reloaded during the add')
        assert.deepInclude(added, { name: 'docs', enabled: true, target: 'http://127.0.0.1:9/mcp' })
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a switch answers how the server stands after it, not before', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { state, reloader } = reloadDuringSave()
        const kernel = yield* makeKernel([mcpPlugin({ connectTimeout: '1 second' }), reloader])
        state.kernel = Option.some(kernel)
        yield* kernel.invoke(mcpServersAdd, { server: docs })

        state.armed = true
        const off = yield* kernel.invoke(mcpServersDisable, { name: 'docs' })
        assert.isFalse(state.armed, 'the plugins reloaded during the disable')
        assert.deepInclude(off, { name: 'docs', enabled: false, state: 'disconnected' })

        state.armed = true
        const on = yield* kernel.invoke(mcpServersEnable, { name: 'docs' })
        assert.isFalse(state.armed, 'the plugins reloaded during the enable')
        assert.isTrue(on.enabled)
      }),
    ).pipe(Effect.provide(services())),
  )
})
