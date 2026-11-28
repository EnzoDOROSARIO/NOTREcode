import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('mao status', () => {
  live(
    'names what plugins.load switches off and which model answers a turn, so neither line reads as "plugins are off"',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const status = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['status'] })
        assert.isTrue(status.success, status.output)
        // The setting names the plugin files; the builtins load whatever it says, so the line says which is which.
        assert.include(status.stdout, 'plugins off: no plugin file loads, the builtins below do')
        assert.match(status.stdout, /^builtins threads, runs, inbox/mu)
        // A fresh installation has no account: the one line a new user needs names the model and the next step.
        assert.match(status.stdout, /^model   offline\/default \(nothing answers yet: mao setup\)$/mu)
      }),
    20_000,
  )
})
