import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { leftoversPlugin } from '@notrecode/leftovers'
import { leftoversList } from '@notrecode/leftovers/contracts'
import { Effect, Schema } from 'effect'
import { processesShutdown, processesStart } from '../src/contracts.ts'
import { processesSupervisorPlugin } from '../src/index.ts'
import { installation, kernelWith, nodeCommand, script, shutdown } from './harness.ts'

/**
 * `plugins.disable` as the plugin manager declares it, reduced to what this seam reads: the manager reaches this package
 * through the runtime, so its contract cannot be imported here. The stand-in answers what the manager answers once the
 * plugin is unloaded; the follow-up is the supervisor plugin's `finalize`.
 */
const FollowUp = Schema.Struct({ plugin: Schema.String, message: Schema.String, next: Schema.String })
const pluginsDisable = defineOperation({
  id: 'plugins.disable',
  kind: 'mutation',
  description: 'Disable a plugin (test stand-in for the plugin manager).',
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ id: Schema.String, followUps: Schema.optionalKey(Schema.Array(FollowUp)) }),
})
const manager = definePlugin({
  id: 'manager-stand-in',
  version: '0.0.0',
  operations: [pluginsDisable],
  setup: Effect.succeed([contribute(pluginsDisable).impl({ name: 'manager', run: input => Effect.succeed({ id: input.id }) })]),
})

/** What is left once `processes` is disabled: the supervisor's own plugin, the leftovers and the manager. */
const withoutProcesses = (home: string) =>
  makeKernel([processesSupervisorPlugin({ home }), leftoversPlugin({ kinds: ['process'], home }), manager]).pipe(Effect.provide(NodeServices.layer))

/** Real supervisor and child: the claim is that a process outliving its plugin can still be seen and stopped. */
describe('processes-supervisor', () => {
  it.live(
    'names the processes that keep running when processes is disabled, and still lists and stops them without it',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const sleeper = yield* script('setInterval(() => {}, 1000)\n')
        const host = yield* Host
        const full = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const started = yield* full.invoke(processesStart, { name: 'outlives', command: nodeCommand(sleeper.file), cwd: sleeper.directory })
            assert.strictEqual(started.status, 'running')
            const left = yield* withoutProcesses(home)

            const disabled = yield* left.invoke(pluginsDisable, { id: 'processes' })
            assert.deepStrictEqual(
              disabled.followUps?.map(followUp => followUp.next),
              ['notre processes shutdown --yes'],
            )
            assert.include(disabled.followUps?.[0]?.message ?? '', '1 process keeps running')
            // Another plugin's disable says nothing about processes.
            assert.isUndefined((yield* left.invoke(pluginsDisable, { id: 'memory' })).followUps)

            const listed = yield* left.invoke(leftoversList, { kinds: ['process'] })
            assert.deepStrictEqual(
              listed.kinds.map(kind => kind.state),
              ['ok'],
              'the process kind still answers with processes disabled',
            )

            const stopped = yield* left.invoke(processesShutdown, { confirm: true })
            assert.deepStrictEqual(stopped.stopped, ['outlives'])
            assert.isFalse(yield* host.isAlive(started.pid ?? -1), 'the child went with the supervisor')
            // Nothing runs any more: the disable follow-up is gone, and no supervisor was started to say so.
            assert.isUndefined((yield* left.invoke(pluginsDisable, { id: 'processes' })).followUps)
          }),
          shutdown(full),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    // A supervisor spawn and a Node child: 250–500 ms each on a loaded machine, plus the stop grace.
    30_000,
  )
})
