import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { ConfigResolveFailed, configResolve } from '@notrecode/runtime-contracts/config-resolve'
import { Effect } from 'effect'

/** Answers `config.resolve` as the runtime does: `held` only reads, `broken` has settings nobody can read. */
export const heldThreads = definePlugin({
  id: 'fixture-settings',
  version: '1.0.0',
  operations: [configResolve],
  setup: Effect.succeed([
    contribute(configResolve).impl({
      name: 'threads',
      run: input =>
        input.threadId === 'broken'
          ? Effect.fail(new ConfigResolveFailed({ key: input.key, message: 'the document is damaged', hint: 'restore it' }))
          : Effect.succeed({
              key: input.key,
              value: input.key === 'approvals.onlyReads' ? input.threadId === 'held' : null,
              source: 'thread' as const,
              apply: 'live' as const,
              threadScoped: true,
            }),
    }),
  ]),
})
