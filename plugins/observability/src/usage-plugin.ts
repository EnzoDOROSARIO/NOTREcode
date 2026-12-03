import { contribute, CurrentInvocation, definePlugin, Kernel } from '@maocode/kernel'
import { type UsageEntry, type UsageGroup, usageRecord, usageReport } from '@maocode/runtime-contracts/usage'
import { Clock, Effect, Schema } from 'effect'
import { type ThreadUsage, usageThread } from './contracts.ts'
import { UsageStore } from './usage-store.ts'

/** The most turns one thread's meter counts: `runs.list`'s own ceiling. */
const turnsRead = 1000

/** `runs.list`'s answer, counted only: the runs plugin is an optional peer, reached by id as the inspector does. */
const decodeRuns = Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))

/** One thread's usage row as the meter line reads it: a thread nothing recorded for costs nothing yet. */
const threadUsage = (options: { readonly turns: number | null; readonly usage: UsageGroup | undefined }): ThreadUsage => {
  const usage = options.usage
  if (usage === undefined) return { turns: options.turns, steps: 0, tokens: 0, cacheHit: null, costMicros: 0 }
  return {
    turns: options.turns,
    steps: usage.calls,
    tokens: usage.inputTokens + usage.outputTokens,
    cacheHit: usage.inputTokens === 0 ? null : Math.round((usage.cachedTokens / usage.inputTokens) * 100),
    costMicros: usage.costMicros,
  }
}

/**
 * `usage.record`, `usage.report` and `usage.thread` over whichever `UsageStore` the entry point provides. A model plugin
 * records after each call (or a `finalize` contribution does it for any operation that returns usage).
 */
export const usagePlugin = definePlugin({
  id: 'usage',
  version: '1.0.0',
  operations: [usageRecord, usageReport, usageThread],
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
      contribute(usageThread).impl({
        name: 'store',
        run: Effect.fn('usage thread')(function* (input) {
          const kernel = yield* Kernel
          // Turns are the runs plugin's: without it the figure is unknown, never a zero.
          const [turns, report] = yield* Effect.all(
            [
              kernel.invokeEncoded('runs.list', { threadId: input.threadId, kind: 'agent.turn', limit: turnsRead }).pipe(
                Effect.flatMap(decodeRuns),
                Effect.map(runs => runs.length),
                Effect.orElseSucceed(() => null),
              ),
              store.report({ groupBy: 'thread', thread: input.threadId }),
            ],
            { concurrency: 2 },
          )
          return threadUsage({ turns, usage: report.groups[0] })
        }),
      }),
    ]
  }),
})
