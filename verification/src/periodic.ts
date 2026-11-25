import { Host } from '@maocode/host'
import { Console, Effect, Path, Runtime, Schema } from 'effect'
import { type Check, type CheckContext, type CheckResult, CheckFailure, Checks, type Platform, platforms } from './check.ts'
import { missingOf } from './requirements.ts'
import { type Report, type ReportedCheck, Reports } from './report.ts'

const usage = `node verification/src/main.ts (--all | --only <id|prefix.*>...) [--skip-slow] [--dry] [--out <dir>] [--timeout-ms <n>] [--json]

Every check is described in verification/README.md and closes a row of plans/17-verification-debt.md. A skipped check is
not evidence: it stays in the ledger until a machine with the requirement runs it.`

/** A command line the runner cannot act on: exit code 2, like any CLI usage error. */
export class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

/**
 * A run with neither `--only` nor `--all`: some checks spend tokens, a subscription or a cloud bill, so a bare
 * `pnpm run verify:periodic` lists them and starts nothing (dshfiles' `check:e2e` guard, plans/14 X-13).
 */
export class UnfilteredRun extends Schema.TaggedError<UnfilteredRun>()('UnfilteredRun', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

/** The flags while they are being read; `parse` returns them as `Arguments`. */
interface ParsingArguments {
  all: boolean
  skipSlow: boolean
  dry: boolean
  json: boolean
  only: Array<string>
  out: string | undefined
  timeoutMs: number
}

interface Arguments {
  readonly all: boolean
  readonly skipSlow: boolean
  readonly dry: boolean
  readonly json: boolean
  readonly only: ReadonlyArray<string>
  readonly out: string | undefined
  readonly timeoutMs: number
}

const parse = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const result: ParsingArguments = {
      all: false,
      skipSlow: false,
      dry: false,
      json: false,
      only: [],
      out: undefined,
      timeoutMs: 300_000,
    }
    for (let index = 0; index < args.length; index++) {
      const flag = args[index]
      const value = () => {
        const next = args[++index]
        return next === undefined ? Effect.fail(new UsageError({ message: `${flag} needs a value`, hint: usage })) : Effect.succeed(next)
      }
      switch (flag) {
        case '--all':
          result.all = true
          break
        case '--dry':
          result.dry = true
          break
        case '--skip-slow':
          result.skipSlow = true
          break
        case '--json':
          result.json = true
          break
        case '--only': {
          const spec = yield* value()
          result.only.push(...spec.split(',').filter(entry => entry !== ''))
          break
        }
        case '--out':
          result.out = yield* value()
          break
        case '--timeout-ms': {
          const spec = yield* value()
          const parsed = Number.parseInt(spec, 10)
          if (Number.isNaN(parsed) || parsed <= 0) return yield* new UsageError({ message: `--timeout-ms needs a positive number, got ${spec}`, hint: usage })
          result.timeoutMs = parsed
          break
        }
        default:
          return yield* new UsageError({ message: `unknown argument ${flag}`, hint: usage })
      }
    }
    if (result.all && result.only.length > 0) return yield* new UsageError({ message: '--all and --only select differently; pass one of them', hint: usage })
    return result satisfies Arguments
  })

/** `sdk/browser-bundle` exactly, or a whole topic as `sdk.*` or `sdk/*` (ids are `<topic>/<slug>`). */
const topicOf = (pattern: string) => (pattern.endsWith('.*') || pattern.endsWith('/*') ? pattern.slice(0, -2) : undefined)

const matches = (patterns: ReadonlyArray<string>, id: string) =>
  patterns.length === 0 ||
  patterns.some(pattern => {
    const topic = topicOf(pattern)
    return topic === undefined ? id === pattern : id.startsWith(`${topic}/`)
  })

const platformOf = (host: string): Platform => platforms.find(each => each === host) ?? 'linux'

const glyph = (status: ReportedCheck['status']) => (status === 'passed' ? '✓' : status === 'failed' ? '✗' : '⤼')

const line = (check: Check, result: CheckResult) =>
  `${glyph(result.status)} ${check.id} — ${result.detail}${result.status === 'skipped' ? '' : ` (${check.cost})`}`

/** The check list a refused run prints: id, spend class and what it proves, one per line, in report order. */
const listing = (checks: ReadonlyArray<Check>) => {
  const width = Math.max(...checks.map(check => check.id.length))
  return checks.map(check => `  ${check.id.padEnd(width)}  ${check.cost.padEnd(7)}  ${check.slow === true ? 'slow  ' : '      '}${check.title}`).join('\n')
}

const spendSummary = (checks: ReadonlyArray<Check>) => {
  const spending = checks.filter(check => check.cost === 'tokens' || check.cost === 'money')
  return `${spending.length} of ${checks.length} checks spend tokens or money (${spending.map(check => check.id).join(', ')})`
}

/** Runs one check, turning its failure (or a timeout) into a failed result so one check never stops the run. */
const runOne = (options: { readonly check: Check; readonly context: CheckContext; readonly timeoutMs: number }) =>
  Effect.scoped(options.check.run(options.context)).pipe(
    Effect.catchTag('CheckFailure', failure => Effect.succeed(Checks.failed(failure))),
    Effect.timeout(`${options.timeoutMs} millis`),
    Effect.catchTag('TimeoutError', () =>
      Effect.succeed({
        status: 'failed',
        detail: `did not finish in ${options.timeoutMs} ms`,
        evidence: `timeout: ${options.check.id}`,
      } satisfies CheckResult),
    ),
  )

/**
 * The runner behind `pnpm run verify:periodic`, over any check list (the tests pass their own). Without `--only` or
 * `--all` a real run fails with `UnfilteredRun` before a single requirement is probed; `--dry` always lists.
 */
const run = Effect.fn('verify periodic')(function* (options: {
  readonly args: ReadonlyArray<string>
  readonly checks: ReadonlyArray<Check>
  readonly repoRoot: string
}) {
  const path = yield* Path.Path
  const args = yield* parse(options.args)
  const checks = options.checks
  const host = yield* Host
  const context: CheckContext = { repoRoot: options.repoRoot, env: yield* host.env, platform: platformOf(host.platform) }
  if (!args.dry && !args.all && args.only.length === 0)
    return yield* new UnfilteredRun({
      message: `verify:periodic runs nothing without a filter: ${spendSummary(checks)}.\n\n${listing(checks)}`,
      hint: [
        'Pick what to run, then re-run:',
        '  pnpm run verify:periodic --only <id|prefix.*>   one check or one topic',
        '  pnpm run verify:periodic --dry                  what this machine would run or skip; runs nothing',
        '  pnpm run verify:periodic --all                  every check this machine can run, spending included',
        '  … --skip-slow                                   leave out the slow ones (the browser smoke)',
      ].join('\n'),
    })
  const selected = checks.filter(check => matches(args.only, check.id) && !(args.skipSlow && check.slow === true))
  if (selected.length === 0)
    return yield* new UsageError({
      message: `no check matches ${args.only.join(', ')}`,
      hint: `Checks: ${checks.map(check => check.id).join(', ')}`,
    })

  if (args.dry) {
    yield* Console.log(`${selected.length} checks; a missing requirement skips, it never fails:\n`)
    for (const check of selected) {
      const missing = yield* missingOf({ requires: check.requires, context })
      if (missing.length === 0) yield* Console.log(`✓ would run   ${check.id} (${check.cost}${check.slow === true ? ', slow' : ''}) — ${check.title}`)
      else yield* Console.log(`⤼ would skip  ${check.id} (${check.cost}${check.slow === true ? ', slow' : ''}) — ${missing.join('; ')}`)
    }
    yield* Console.log('\nDry run: nothing ran and no result file was written.')
    return 0
  }

  const startedAt = new Date().toISOString()
  const reported: Array<ReportedCheck> = []
  for (const check of selected) {
    const started = Date.now()
    const missing = yield* missingOf({ requires: check.requires, context })
    const result: CheckResult =
      missing.length > 0 ? { status: 'skipped', detail: missing.join('; ') } : yield* runOne({ check, context, timeoutMs: args.timeoutMs })
    yield* Console.log(line(check, result))
    const entry: ReportedCheck = {
      id: check.id,
      title: check.title,
      cost: check.cost,
      ledger: check.ledger,
      status: result.status,
      detail: result.detail,
      durationMs: Date.now() - started,
    }
    reported.push(result.evidence === undefined ? entry : { ...entry, evidence: result.evidence })
  }

  const report: Report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    platform: `${context.platform} ${host.arch}`,
    node: host.nodeVersion ?? 'unknown',
    repoRoot: options.repoRoot,
    checks: reported,
    summary: Reports.summarize(reported),
  }
  const written = yield* Reports.write({ directory: args.out ?? path.join(options.repoRoot, 'verification', 'results'), report })
  yield* Console.log(`\n${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped → ${written.markdownPath}`)
  if (args.json) yield* Console.log(JSON.stringify(report, null, 2))
  if (report.summary.failed > 0)
    return yield* new CheckFailure({
      message: `${report.summary.failed} periodic check(s) failed`,
      hint: `Read ${written.markdownPath}; fix the claim or the code, then re-run \`pnpm run verify:periodic --only <id>\`.`,
    })
  return 0
})

/** The periodic runner and the pieces its tests pin down: argument parsing, topic matching, the refusal listing. */
export class Periodic {
  static readonly run = run
  static readonly parse = parse
  static readonly matches = matches
  static readonly listing = listing
}
