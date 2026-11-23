import { contribute, definePlugin } from '@maocode/kernel'
import { Effect, SubscriptionRef } from 'effect'
import { createThread, type Thread, watchThreads } from './contracts.ts'

/**
 * The stable base plugin. The store is created outside `setup` because `setup` runs again for every generation;
 * threads must survive a reload of the watched plugins.
 */
export const makeThreadsPlugin = (store: SubscriptionRef.SubscriptionRef<ReadonlyArray<Thread>>) =>
  definePlugin({
    id: 'threads',
    version: '1.0.0',
    operations: [createThread, watchThreads],
    setup: Effect.succeed([
      contribute(createThread).impl({
        name: 'memory',
        strength: 'default',
        run: input =>
          SubscriptionRef.modify(store, threads => {
            const thread = { id: `t${threads.length + 1}`, title: input.title.trim() === '' ? 'Untitled' : input.title.trim() }
            return [thread, [...threads, thread]]
          }),
      }),
      contribute(watchThreads).impl({ name: 'memory', strength: 'default', run: () => SubscriptionRef.changes(store) }),
    ]),
  })
