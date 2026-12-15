import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { PortablePlatform } from '@notrecode/host/portable-platform'
import { Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { LintRatchet } from './ratchet.ts'

/**
 * `node tooling/lint-ratchet/main.ts [--write]` (part of `pnpm run lint`): runs oxlint once and fails on any error or on
 * a warning rule above its cap in `caps.json`. `--write` lowers the caps to the current counts (never raises them).
 */

class LintRatchetFailed extends Schema.TaggedError<LintRatchetFailed>()('LintRatchetFailed', { message: Schema.String, hint: Schema.String }) {}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const root = path.resolve(import.meta.dirname, '../..')
  const capsPath = path.join(import.meta.dirname, 'caps.json')

  const stdout = yield* Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(path.join(root, 'node_modules/.bin/oxlint'), ['--format=json'], { cwd: root }))
      const [text] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode], { concurrency: 'unbounded' })
      return text
    }),
  ).pipe(Effect.withSpan('oxlint run'))
  const report = yield* Schema.decodeUnknownEffect(LintRatchet.reportFromJson)(stdout).pipe(
    Effect.mapError(
      error =>
        new LintRatchetFailed({
          message: `oxlint did not print a JSON report: ${error.message}`,
          hint: 'Run `pnpm exec oxlint` to see its own error (a broken .oxlintrc.json or JS plugin).',
        }),
    ),
  )
  const caps = yield* Schema.decodeUnknownEffect(LintRatchet.capsFromJson)(yield* fs.readFileString(capsPath))
  const verdict = LintRatchet.judge({ diagnostics: report.diagnostics, caps })

  if (args.includes('--write')) {
    yield* fs.writeFileString(capsPath, `${JSON.stringify(LintRatchet.lowered({ caps, counts: verdict.counts }), null, 2)}\n`)
    yield* Console.log(`Lowered ${verdict.slack.length} cap(s) in ${path.relative(root, capsPath)}.`)
  }
  for (const error of verdict.errors) yield* Console.error(`error ${error.code} ${error.filename}:${error.labels[0]?.span.line ?? 0} ${error.message}`)
  for (const overrun of verdict.overruns) {
    yield* Console.error(`over cap: ${overrun.rule} ${overrun.count} > ${overrun.cap}`)
    for (const line of LintRatchet.findingsOf({ diagnostics: report.diagnostics, rule: overrun.rule })) yield* Console.error(`  ${line}`)
  }
  if (verdict.errors.length > 0 || verdict.overruns.length > 0) {
    return yield* new LintRatchetFailed({
      message: `${verdict.errors.length} lint error(s), ${verdict.overruns.length} warning rule(s) above their cap.`,
      hint: 'Fix the new findings listed above (each names its file and line). Never raise a cap to pass: lower it with `node tooling/lint-ratchet/main.ts --write` after removing findings.',
    })
  }
  const warnings = Object.values(verdict.counts).reduce((sum, count) => sum + count, 0)
  const lowerable = verdict.slack.length === 0 ? '' : ` ${verdict.slack.length} cap(s) can go down: run with --write.`
  return yield* Console.log(`oxlint: 0 errors, ${warnings} warnings within caps.${lowerable}`)
})

NodeRuntime.runMain(program.pipe(Effect.provide(PortablePlatform.layer(NodeServices.layer))))
