import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { usageRecord, usageReport } from '@notrecode/runtime-contracts/usage'
import { usagePlugin } from '@notrecode/usage'
import { usageDashboard } from '@notrecode/usage/contracts'
import { memoryUsageStore } from '@notrecode/usage/store'
import { usageLine } from '@notrecode/usage/usage-lines'
import { Effect, Option } from 'effect'
import { TestClock } from 'effect/testing'
import { codexProtocol, opencodeProtocol } from '../src/index.ts'

/**
 * One prompt of 1 000 tokens, 700 read from the cache and 100 written to it, answered with 50 tokens of which 20 are
 * reasoning, in the words of each program. Whatever a program counts apart, every reader must see the same call.
 */
const programs = [
  {
    name: 'opencode',
    protocol: opencodeProtocol,
    line: {
      type: 'step_finish',
      timestamp: 1_764_000_000_000,
      sessionID: 'ses-1',
      part: {
        id: 'prt-3',
        sessionID: 'ses-1',
        messageID: 'msg-1',
        type: 'step-finish',
        reason: 'stop',
        cost: 0,
        tokens: { input: 200, output: 30, reasoning: 20, cache: { read: 700, write: 100 } },
      },
    },
  },
  {
    name: 'codex',
    protocol: codexProtocol,
    line: {
      type: 'turn.completed',
      usage: { input_tokens: 1_000, cached_input_tokens: 700, cache_write_input_tokens: 100, output_tokens: 50, reasoning_output_tokens: 20 },
    },
  },
]

const day = 86_400_000

describe.each(programs)('what the readers of usage make of one $name call', ({ name, protocol, line }) => {
  it.effect('the cache hit rate is over the whole prompt, and the parts add up to it once', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10 * day)
      const kernel = yield* makeKernel([usagePlugin])
      const events = Option.getOrElse(protocol.parseLine(JSON.stringify(line)), () => [])
      const usage = events.flatMap(event => (event._tag === 'Usage' ? [event] : []))
      assert.lengthOf(usage, 1)
      for (const { inputTokens, outputTokens, cachedTokens, cacheWriteTokens, costMicros } of usage) {
        yield* kernel.invoke(usageRecord, {
          provider: name,
          model: 'm',
          inputTokens,
          outputTokens,
          cachedTokens,
          ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
          costMicros,
          measured: true,
        })
      }

      const report = yield* kernel.invoke(usageReport, { groupBy: 'provider' })
      assert.deepStrictEqual(
        report.groups.map(group => usageLine(group, 'provider')),
        [`${name}\t1 calls\t1000 in\t50 out\t700 cached (70% hit)\t$0.0000`],
      )

      const dashboard = yield* kernel.invoke(usageDashboard, { from: 9 * day, to: 11 * day })
      const parts = dashboard.buckets
        .filter(bucket => bucket.requests > 0)
        .map(bucket => [bucket.uncachedTokens, bucket.cachedTokens, bucket.cacheWriteTokens, bucket.outputTokens])
      assert.deepStrictEqual(parts, [[200, 700, 100, 50]])
    }).pipe(Effect.provide(memoryUsageStore)),
  )
})
