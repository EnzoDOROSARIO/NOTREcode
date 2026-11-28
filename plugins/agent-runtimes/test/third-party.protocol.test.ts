import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { harnessVersionTargets, protocolRegistry } from '@maocode/agent-runtime-contracts'
import { fakeProtocol, protocolCases } from '@maocode/agent-runtime-contracts/testing'
import { contribute, definePlugin, Kernel, type Plugin } from '@maocode/kernel'
import { Effect, Layer, Option } from 'effect'
import { builtinProtocols, externalAgentPlugin } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/** Provides a plugin's spawner from the test entry point, as an entry point does at boot. */
const withSpawner = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

/** Registers the operation the runtimes append to; `@maocode/ai-accounts` does this in a real installation. */
const versionTargetsPlugin = definePlugin({
  id: 'test-version-targets',
  version: '1',
  operations: [harnessVersionTargets],
  setup: Effect.succeed([contribute(harnessVersionTargets).impl({ name: 'targets', run: () => Effect.succeed([]) })]),
})

/** One process lifetime whose only external runtime is the one `plugins` names, reporting what it loaded. */
const versionTargets = (plugins: ReadonlyArray<Plugin<never>>) =>
  Effect.flatMap(scratch, options =>
    session(
      {
        home: options.home,
        workspace: options.workspace,
        fakeCli: options.fakeCli,
        fakeCopilot: options.fakeCopilot,
        fakeOpencode: options.fakeOpencode,
        fakeVibe: options.fakeVibe,
        mode: 'claude',
        plugins,
      },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        return yield* kernel.invoke(harnessVersionTargets, {})
      }),
    ),
  )

describe('a protocol this repository does not ship', () => {
  it.effect('runs as an external agent beside the built-in runtimes', () =>
    Effect.gen(function* () {
      const runtime = externalAgentPlugin(
        { id: 'fake-cli', description: 'A CLI this repository does not ship.', protocol: 'fake-cli' },
        { protocols: [fakeProtocol] },
      )
      const targets = yield* versionTargets([withSpawner(runtime, NodeServices.layer), versionTargetsPlugin])
      assert.deepStrictEqual(
        targets.find(target => target.agent === 'fake-cli'),
        { agent: 'fake-cli', protocol: 'fake-cli', binary: 'fake-cli', args: [] },
      )
      // The built-ins are still there: a provider adds itself, it does not replace them.
      assert.isTrue(targets.some(target => target.agent === 'claude-code'))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('every protocol obeys the same cases, the fake and the five built-ins alike', () =>
    Effect.sync(() => {
      for (const protocol of [fakeProtocol, ...builtinProtocols]) {
        for (const protocolCase of protocolCases) {
          const { ok, observed } = protocolCase.verify(protocol)
          assert.isTrue(ok, `${protocol.id}: ${protocolCase.name}: ${JSON.stringify(observed)}`)
        }
      }
    }),
  )

  it.effect('an id nothing registered is not resolved, so the runtime can name the ids it has', () =>
    Effect.sync(() => {
      const registry = protocolRegistry(builtinProtocols)
      assert.isTrue(Option.isNone(registry.of('fake-cli')))
      assert.deepStrictEqual(registry.known(), ['claude-code', 'codex', 'opencode', 'copilot', 'vibe'])
      assert.isTrue(Option.isSome(protocolRegistry([...builtinProtocols, fakeProtocol]).of('fake-cli')))
    }),
  )
})
