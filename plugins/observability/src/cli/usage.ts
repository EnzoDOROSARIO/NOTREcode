import { Caller, defineCliCommand, failure, Output, render } from '@maocode/cli-plugin'
import { Clock, Effect, Schema } from 'effect'
import { usageReport } from '../contracts.ts'
import { emptyUsageLine, usageLine } from '../usage-lines.ts'

/** The groups `mao usage --by` takes, in the order the contract lists them. */
const groupBys = ['participant', 'thread', 'model'] as const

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
const sinceFrom = (value: string) =>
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
      return yield* failure(
        `--since ${value} is not a duration or a date`,
        'Use a duration such as 7d, 24h or 90m, or an ISO date such as 2026-11-01.',
        'invalid_value',
      )
    return at
  })

/** `mao usage` and `mao usage report`: the same report, grouped by participant unless `--by` names another. */
const report = (options: { readonly by?: (typeof groupBys)[number] | undefined; readonly since?: string | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const from = options.since === undefined ? undefined : yield* sinceFrom(options.since)
    const asked = yield* caller.invoke(usageReport, { groupBy: options.by ?? 'participant', ...(from === undefined ? {} : { from }) })
    yield* render(
      asked,
      asked.groups.length === 0 ? out.line(emptyUsageLine) : Effect.forEach(asked.groups, group => out.line(usageLine(group)), { discard: true }),
    )
  })

/** The two `usage` rows share one module: `mao usage` runs the report, `mao usage report` is the same command spelled out. */
export const usageCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    by: Schema.optionalKey(Schema.Literals(groupBys).annotate({ description: 'Group by participant (default), thread or model.' })),
    since: Schema.optionalKey(
      Schema.String.annotate({ description: 'Only calls since this moment: a duration (7d, 24h, 90m, 2w) or an ISO date such as 2026-11-01.' }),
    ),
  }),
  run: ({ flags }) => report({ by: flags.by, since: flags.since }),
})
