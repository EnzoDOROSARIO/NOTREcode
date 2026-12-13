import { assert, layer } from '@effect/vitest'
import { Effect } from 'effect'
import { basePlugin, catalogPlugin, exposedTools, uiEntries } from './fixtures.ts'
import { emptyGrant, isolatedWorkspace } from './isolation.ts'
import { expectTag, platform } from './workspace.ts'

/**
 * Declares UI and exposed tools the way first-party plugins do: `exposeTools` through the kernel's `whenLoaded`, and
 * `contributeUi` through a `contributeEach` whose `select` is a closure (the layout's own copy of `whenLoaded`).
 * The targets come from `contracts`, the operations the plugin uses but does not define.
 */
/** This test claims conditional contributions, so a host that cannot take the network away still starts the child. */
const unenforced = { network: { allowUnenforced: true } } as const

const conditionalSource = (options: { readonly id: string; readonly fixtures: string }) => `
import { contribute, contributeEach } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect, Schema } from 'effect'
import { exposedTools, uiEntries } from '${options.fixtures}'

export const contracts = [exposedTools, uiEntries]

const ping = defineOperation({ id: '${options.id}.ping', kind: 'query', input: Schema.Struct({}), output: Schema.String })
const panel = contribute(uiEntries).finalize({
  name: 'ui-${options.id}',
  map: entries => Effect.succeed([...entries, { _tag: 'SlotItem', plugin: '${options.id}', slot: 'statusbar.items', id: 'ping' }]),
})

export default definePlugin({
  id: '${options.id}',
  version: '1.0.0',
  operations: [ping],
  setup: Effect.succeed([
    contribute(ping).impl({ name: 'ping', run: () => Effect.succeed('pong') }),
    whenLoaded(contribute(exposedTools).finalize({ name: 'expose', map: exposed => Effect.succeed([...exposed, { _tag: 'Tool', operation: ping.id }]) })),
    contributeEach({ select: operation => operation.id === uiEntries.id, build: () => panel.spec }),
  ]),
})
`

layer(platform, { excludeTestServices: true, timeout: '20 seconds' })('an isolated plugin with conditional contributions', it => {
  it.effect(
    'contributes its exposed tools and UI when their operations are loaded',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { kernel, host } = yield* isolatedWorkspace({
            id: 'exposer',
            grant: emptyGrant,
            source: conditionalSource,
            base: [basePlugin, catalogPlugin],
            isolation: unenforced,
          })
          yield* expectTag(yield* host.reload, 'Reloaded')
          assert.deepStrictEqual(yield* kernel.invoke(exposedTools, {}), [{ _tag: 'Tool', operation: 'exposer.ping' }])
          assert.deepStrictEqual(yield* kernel.invoke(uiEntries, {}), [{ _tag: 'SlotItem', plugin: 'exposer', slot: 'statusbar.items', id: 'ping' }])
          assert.strictEqual(yield* kernel.invokeEncoded('exposer.ping', {}), 'pong')
        }),
      ),
    // Its own child, one Node boot with the kernel and Effect.
    10_000,
  )

  it.effect(
    'still loads, without them, when the plugin defining those operations is absent',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { kernel, host } = yield* isolatedWorkspace({ id: 'lonely', grant: emptyGrant, source: conditionalSource, isolation: unenforced })
          yield* expectTag(yield* host.reload, 'Reloaded')
          assert.strictEqual(yield* kernel.invokeEncoded('lonely.ping', {}), 'pong')
          assert.notInclude(
            (yield* kernel.operations).map(operation => operation.id),
            exposedTools.id,
          )
        }),
      ),
    // Its own child, one Node boot with the kernel and Effect.
    10_000,
  )
})
