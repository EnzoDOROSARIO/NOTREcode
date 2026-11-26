import { usageReport } from '@maocode/observability'
import { Clock, Effect } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors, type CliFailure } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/** Mirrors `UsageGroupBy` in the observability contract. */
export const usageGroupBys = ['participant', 'thread', 'model'] as const
export type UsageGroupBy = (typeof usageGroupBys)[number]

export interface UsageReportOptions {
  readonly by: UsageGroupBy | undefined
  readonly since: string | undefined
  readonly target: RemoteTarget
}

const durationPattern = /^(?<amount>\d+)(?<unit>[smhdw])$/u

const unitMillis = (unit: string | undefined): number | undefined => {
  switch (unit) {
    case 's':
      return 1_000
    case 'm':
      return 60_000
    case 'h':
      return 3_600_000
    case 'd':
      return 86_400_000
    case 'w':
      return 604_800_000
    default:
      return undefined
  }
}

/**
 * `--since` is a duration back from now (`7d`, `24h`, `90m`, `2w`) or a date (ISO 8601, e.g. `2026-11-01`).
 * An unreadable value is a usage error naming both accepted forms, never a silently unbounded report.
 */
const sinceFrom = (value: string): Effect.Effect<number, CliFailure> =>
  Effect.gen(function* () {
    const match = durationPattern.exec(value)
    const millis = match === null ? undefined : unitMillis(match.groups?.unit)
    if (match !== null && millis !== undefined) {
      const amount = Number(match.groups?.amount)
      const now = yield* Clock.currentTimeMillis
      return now - amount * millis
    }
    const at = Date.parse(value)
    if (Number.isNaN(at))
      return yield* cliErrors.failure(
        `--since ${value} is not a duration or a date`,
        'Use a duration such as 7d, 24h or 90m, or an ISO date such as 2026-11-01.',
        'invalid_value',
      )
    return at
  })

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

const report = (options: UsageReportOptions) =>
  withCaller(options.target, { capabilities: [], pluginLoad: 'off' }, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const from = options.since === undefined ? undefined : yield* sinceFrom(options.since)
      const report = yield* caller
        .invoke(usageReport, { groupBy: options.by ?? 'participant', ...(from === undefined ? {} : { from }) })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        report,
        report.groups.length === 0
          ? out.line('no usage recorded yet; a model call records it (for example `mao chat new "hi"`).')
          : Effect.forEach(
              report.groups,
              group =>
                out.line(
                  `${group.key ?? '(no thread)'}\t${group.calls} calls\t${group.inputTokens} in\t${group.outputTokens} out\t${group.cachedTokens} cached (${hitPercent(group)}% hit)\t${dollars(group.costMicros)}${group.estimatedCalls > 0 ? `\t${group.estimatedCalls} estimated` : ''}`,
                ),
              { discard: true },
            ),
      )
    }),
  )

/** The usage commands, grouped so the module has one export. */
export const usage = { report }
