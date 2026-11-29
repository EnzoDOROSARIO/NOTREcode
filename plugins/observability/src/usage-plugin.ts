import { contribute, CurrentInvocation, definePlugin } from '@maocode/kernel'
import { type UsageEntry, usageRecord, usageReport } from '@maocode/runtime-contracts/usage'
import { Clock, Effect } from 'effect'
import { UsageStore } from './usage-store.ts'

/**
 * `usage.record` and `usage.report` over whichever `UsageStore` the entry point provides. A model plugin records
 * after each call (or a `finalize` contribution does it for any operation that returns usage).
 */
export const usagePlugin = definePlugin({
  id: 'usage',
  version: '1.0.0',
  operations: [usageRecord, usageReport],
  setup: Effect.gen(function* () {
    const store = yield* UsageStore
    return [
      contribute(usageRecord).impl({
        name: 'store',
        run: input =>
          Effect.gen(function* () {
            const invocation = yield* CurrentInvocation
            const thread = input.thread ?? invocation.scope.thread
            const entry: UsageEntry = {
              provider: input.provider,
              model: input.model,
              participant: input.participant ?? invocation.participant.id,
              account: input.account ?? null,
              project: input.project ?? invocation.scope.project ?? null,
              inputTokens: input.inputTokens,
              outputTokens: input.outputTokens,
              cachedTokens: input.cachedTokens,
              cacheWriteTokens: input.cacheWriteTokens ?? 0,
              costMicros: input.costMicros,
              measured: input.measured,
              at: yield* Clock.currentTimeMillis,
            }
            const recorded: UsageEntry = thread === undefined ? entry : { ...entry, thread }
            yield* store.append(recorded)
            return recorded
          }),
      }),
      contribute(usageReport).impl({ name: 'store', run: query => store.report(query) }),
    ]
  }),
})
