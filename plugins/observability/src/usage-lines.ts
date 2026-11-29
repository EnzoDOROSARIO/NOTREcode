import type { UsageGroup, UsageGroupBy } from './contracts.ts'

const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`

/**
 * Cache reads as a share of the whole prompt. Every row counts the cached tokens in `inputTokens` (the models providers
 * and the external runtimes both), so hits over input is the rate; a row recorded by a CLI that reports its cached
 * tokens outside the prompt (Claude Code: `input_tokens` is the uncached part) can carry more cached than input, and
 * then the prompt was at least that large: report 100%, never a rate over it.
 */
const hitPercent = (group: { readonly inputTokens: number; readonly cachedTokens: number }) => {
  const prompt = Math.max(group.inputTokens, group.cachedTokens)
  return prompt === 0 ? 0 : Math.min(100, Math.round((group.cachedTokens / prompt) * 100))
}

/**
 * How a `null` key reads, per breakdown: a row whose account or project was never recorded says which one is missing
 * instead of borrowing another dimension's words.
 */
const noneOf = {
  participant: '(no participant)',
  thread: '(no thread)',
  model: '(no model)',
  provider: '(no provider)',
  account: '(no account)',
  project: '(no project)',
} as const satisfies Readonly<Record<UsageGroupBy, string>>

/** One usage row: the group, its calls, tokens, cache hit share and cost. */
export const usageLine = (group: UsageGroup, groupBy: UsageGroupBy = 'thread') =>
  `${group.key ?? noneOf[groupBy]}\t${group.calls} calls\t${group.inputTokens} in\t${group.outputTokens} out\t${group.cachedTokens} cached (${hitPercent(group)}% hit)\t${dollars(group.costMicros)}${group.estimatedCalls > 0 ? `\t${group.estimatedCalls} estimated` : ''}`

export const emptyUsageLine = 'no usage recorded yet; a model call records it (for example `mao chat new "hi"`).'
