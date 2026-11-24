import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { Console, Effect, Schema, Stdio } from 'effect'
import { type Check, type CheckContext, type CheckResult, CheckFailure, Checks, type Platform, platforms } from './check.ts'
import { Commands } from './command.ts'
import { checks } from './checks/index.ts'
import { missingOf } from './requirements.ts'
import { type Report, type ReportedCheck, Reports } from './report.ts'
import { Path } from 'effect'

/**
 * `pnpm run verify:periodic`: the checks that cannot be part of `pnpm test` — a real provider, a real CLI, a real host, a
 * packaged bundle, another process. Each check declares what it requires; a missing requirement is a *skip with the
 * reason*, recorded in `verification/results/<date>.json` and the markdown summary beside it, never a failure.
 *
 * `--dry` lists the checks and the reasons they would skip, without running anything and without writing results.
 */

const usage = `node verification/src/main.ts [--dry] [--only <id|prefix.*>]... [--out <dir>] [--timeout-ms <n>] [--json]

Every check is described in verification/README.md and closes a row of plans/17-verification-debt.md. A skipped check is
not evidence: it stays in the ledger until a machine with the requirement runs it.`

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {}

interface Arguments {
  readonly dry: boolean
  readonly json: boolean
  readonly only: ReadonlyArray<string>
  readonly out: string | undefined
  readonly timeoutMs: number
}

const parse = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const result: { dry: boolean; json: boolean; only: Array<string>; out: string | undefined; timeoutMs: number } = {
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
        case '--dry':
          result.dry = true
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
    return result satisfies Arguments
  })

const matches = (patterns: ReadonlyArray<string>, id: string) =>
  patterns.length === 0 || patterns.some(pattern => (pattern.endsWith('.*') ? id.startsWith(pattern.slice(0, -1)) : id === pattern))

const platformOf = (): Platform => {
  const platform = platforms.find(each => each === globalThis.process.platform)
  return platform ?? 'linux'
}

const glyph = (status: ReportedCheck['status']) => (status === 'passed' ? '✓' : status === 'failed' ? '✗' : '⤼')

const line = (check: Check, result: CheckResult) =>
  `${glyph(result.status)} ${check.id} — ${result.detail}${result.status === 'skipped' ? '' : ` (${check.cost})`}`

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

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const stdio = yield* Stdio.Stdio
  const args = yield* parse(yield* stdio.args)
  // `verification/src/main.ts` → `verification/src` → `verification` → the repository root.
  const repoRoot = path.dirname(path.dirname(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))))
  const context: CheckContext = { repoRoot, env: Commands.env(), platform: platformOf() }
  const selected = checks.filter(check => matches(args.only, check.id))
  if (selected.length === 0)
    return yield* new UsageError({
      message: `no check matches ${args.only.join(', ')}`,
      hint: `Checks: ${checks.map(check => check.id).join(', ')}`,
    })

  if (args.dry) {
    yield* Console.log(`${selected.length} checks; a missing requirement skips, it never fails:\n`)
    for (const check of selected) {
      const missing = yield* missingOf({ requires: check.requires, context })
      if (missing.length === 0) yield* Console.log(`✓ would run   ${check.id} (${check.cost}) — ${check.title}`)
      else yield* Console.log(`⤼ would skip  ${check.id} (${check.cost}) — ${missing.join('; ')}`)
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
    reported.push({
      id: check.id,
      title: check.title,
      cost: check.cost,
      ledger: check.ledger,
      status: result.status,
      detail: result.detail,
      ...(result.evidence === undefined ? {} : { evidence: result.evidence }),
      durationMs: Date.now() - started,
    })
  }

  const report: Report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    platform: `${context.platform} ${globalThis.process.arch}`,
    node: globalThis.process.versions.node,
    repoRoot,
    checks: reported,
    summary: Reports.summarize(reported),
  }
  const written = yield* Reports.write({ directory: args.out ?? path.join(repoRoot, 'verification', 'results'), report })
  yield* Console.log(`\n${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped → ${written.markdownPath}`)
  if (args.json) yield* Console.log(JSON.stringify(report, null, 2))
  if (report.summary.failed > 0)
    return yield* new CheckFailure({
      message: `${report.summary.failed} periodic check(s) failed`,
      hint: `Read ${written.markdownPath}; fix the claim or the code, then re-run \`pnpm run verify:periodic\`.`,
    })
  return 0
}).pipe(Effect.catchTag('UsageError', error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.andThen(Effect.fail(error)))))

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
