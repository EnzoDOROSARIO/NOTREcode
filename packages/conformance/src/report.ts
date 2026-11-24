import { Schema } from 'effect'

/** Every check `runConformance` knows, in the order it reports them. */
export const checkIds = [
  'contracts-serialize',
  'writes-say-when',
  'destructive-confirm',
  'errors-hint',
  'exposure-classified',
  'isolated-setup',
  'isolated-grants',
  'no-node-imports',
  'hot-reload',
] as const
export const CheckId = Schema.Literals(checkIds)
export type CheckId = typeof CheckId.Type

/**
 * One problem. `error` fails its check; `warn` is a heuristic (a destructive-sounding verb, an operation nobody
 * implements in isolation) that a reviewer decides on, so it never fails a check on its own.
 */
export const Finding = Schema.Struct({
  severity: Schema.Literals(['error', 'warn']),
  operation: Schema.optionalKey(Schema.String),
  message: Schema.String,
  /** What to change: every finding carries its recovery path. */
  fix: Schema.String,
})
export type Finding = typeof Finding.Type

export const CheckResult = Schema.Struct({
  check: CheckId,
  /** `skip`: the check needs an option the caller did not pass (`sources`, `isolation`), named in `note`. */
  status: Schema.Literals(['pass', 'fail', 'skip']),
  findings: Schema.Array(Finding),
  note: Schema.optionalKey(Schema.String),
})
export type CheckResult = typeof CheckResult.Type

export const ConformanceReport = Schema.Struct({
  plugin: Schema.String,
  version: Schema.String,
  operations: Schema.Array(Schema.String),
  checks: Schema.Array(CheckResult),
})
export type ConformanceReport = typeof ConformanceReport.Type

const resultOf = (check: CheckId, findings: ReadonlyArray<Finding>, note?: string): CheckResult => ({
  check,
  status: findings.some(finding => finding.severity === 'error') ? 'fail' : 'pass',
  findings,
  ...(note === undefined ? {} : { note }),
})

const skipped = (check: CheckId, note: string): CheckResult => ({ check, status: 'skip', findings: [], note })

/** The checks a report failed, by id. */
export const failedChecks = (report: ConformanceReport): ReadonlyArray<CheckId> =>
  report.checks.filter(result => result.status === 'fail').map(result => result.check)

/** A report as plain text: one line per check, then each finding with its fix. */
export const formatReport = (report: ConformanceReport): string =>
  [
    `${report.plugin}@${report.version} (${report.operations.length} operations)`,
    ...report.checks.flatMap(result => [
      `  ${result.status === 'pass' ? 'ok  ' : result.status === 'fail' ? 'FAIL' : 'skip'} ${result.check}${result.note === undefined ? '' : ` — ${result.note}`}`,
      ...result.findings.map(
        finding =>
          `       ${finding.severity === 'error' ? '✗' : '!'} ${finding.operation === undefined ? '' : `${finding.operation}: `}${finding.message} → ${finding.fix}`,
      ),
    ]),
  ].join('\n')

export class ConformanceFailed extends Schema.TaggedError<ConformanceFailed>()('ConformanceFailed', {
  plugin: Schema.String,
  checks: Schema.Array(CheckId),
  report: Schema.String,
  hint: Schema.String,
}) {}

/** Building check results: `of` derives the status from the findings' severities. */
export const Results = { of: resultOf, skipped }
