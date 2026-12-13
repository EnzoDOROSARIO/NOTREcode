import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { contribute } from '../src/contribution.ts'
import { withInvocation } from '../src/invocation.ts'
import { makeKernel } from '../src/kernel.ts'
import { makePlanCache, type PlanCachePolicy } from '../src/plan-cache.ts'
import { definePlugin } from '../src/plugin.ts'
import { coreThreads, threadsList } from './fixtures.ts'
import { human } from './invocation.ts'

const at = (level: 'project' | 'thread', id: string, strength?: 'force') =>
  definePlugin({
    id: `at-${level}`,
    version: '1',
    setup: Effect.succeed([
      contribute(threadsList).impl({
        name: 'impl',
        scope: { level, id },
        ...(strength === undefined ? {} : { strength }),
        run: () => Effect.succeed([{ id: level, title: level, project: 'p1' }]),
      }),
    ]),
  })

const caller = human('me', { scope: { project: 'p1', thread: 't1' }, correlationId: 'c' })

const winner = (kernel: Effect.Success<ReturnType<typeof makeKernel>>) =>
  Effect.map(kernel.invoke(threadsList, { project: 'p1' }).pipe(withInvocation(caller)), threads => threads[0]?.id)

describe('the scope model is data the composition root registers', () => {
  it.live('specificity follows the registered order, not level names', () =>
    Effect.gen(function* () {
      const plugins = [coreThreads, at('project', 'p1'), at('thread', 't1')]
      assert.strictEqual(yield* winner(yield* makeKernel(plugins)), 'thread', 'core vocabulary: thread is most specific')
      const reversed = yield* makeKernel(plugins, { scopes: { levels: ['installation', 'thread', 'project'] } })
      assert.strictEqual(yield* winner(reversed), 'project', 'registered order: project is most specific')
    }),
  )

  it.live('a contribution scoped to a level the model does not register is rejected', () =>
    Effect.gen(function* () {
      const rejected = yield* Effect.flip(makeKernel([coreThreads, at('thread', 't1')], { scopes: { levels: ['installation', 'project'] } }))
      assert.deepStrictEqual(
        rejected.errors.map(error => error.kind),
        ['UnknownScope'],
      )
    }),
  )

  it.live('force is allowed down to the registered floor only', () =>
    Effect.gen(function* () {
      const forced = [coreThreads, at('project', 'p1', 'force')]
      const core = yield* Effect.flip(makeKernel(forced))
      assert.deepStrictEqual(
        core.errors.map(error => error.kind),
        ['ForceBelowFloor'],
      )
      const lowered = yield* makeKernel(forced, { scopes: { levels: ['installation', 'org', 'user', 'project', 'thread'], forceFloor: 'project' } })
      assert.strictEqual(yield* winner(lowered), 'project')
    }),
  )
})

describe('plan cache policy seam', () => {
  it.live('a replacement policy holds the keyed plans; the kernel still keys them per invocation', () =>
    Effect.gen(function* () {
      const capacities: Array<number> = []
      const policy: PlanCachePolicy = capacity => {
        capacities.push(capacity)
        return makePlanCache(capacity)
      }
      const kernel = yield* makeKernel([coreThreads, at('project', 'p1')], { planCacheCapacity: 3, planCachePolicy: policy })
      yield* winner(kernel)
      yield* kernel.invoke(threadsList, { project: 'p2' }).pipe(withInvocation({ ...caller, scope: { project: 'p2' } }))
      assert.deepStrictEqual(capacities, [3])
      assert.deepStrictEqual(yield* kernel.planCache, { size: 2, capacity: 3, evictions: 0 })
    }),
  )
})
