import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Schema } from 'effect'
import { EvalReport, runEval } from '../src/runner.ts'
import { tasks } from '../src/tasks.ts'

/** 16 runs on fresh runtimes (SQLite files), 8 sandbox processes and two `node` test runs: a few seconds locally. */
const suiteTimeout = 90_000

describe('eval runner', () => {
  it.live(
    'a dry run passes every task in both modes and writes the JSON results and the markdown summary',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const outDir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-eval-results-' })
        const outcome = yield* runEval({
          // The default `--model` of `src/main.ts`; that module runs the CLI on import, so the id is spelled here.
          model: 'deepseek/deepseek-flash',
          dry: true,
          modes: ['tools', 'codemode'],
          outDir,
          keyEnv: 'DEEPSEEK_API_KEY',
          maxSteps: 10,
          timeoutMs: 60_000,
        })
        const failures = outcome.report.results.filter(result => !result.success).map(result => `${result.task}/${result.mode}: ${result.detail}`)
        assert.deepStrictEqual(failures, [])
        assert.strictEqual(outcome.report.results.length, tasks.length * 2)
        assert.isAtLeast(tasks.length, 8)

        for (const task of tasks) {
          const tools = outcome.report.results.find(result => result.task === task.id && result.mode === 'tools')
          const codemode = outcome.report.results.find(result => result.task === task.id && result.mode === 'codemode')
          assert.strictEqual(codemode?.modelCalls, 2, `${task.id}: one program, then the answer`)
          assert.strictEqual(codemode?.modelToolCalls, 1)
          assert.isAbove(tools?.modelToolCalls ?? 0, 1, `${task.id}: the tools script calls tools one by one`)
          assert.isAbove(codemode?.operationCalls ?? 0, 0, `${task.id}: the program's calls are counted`)
          assert.isAbove(tools?.inputTokens ?? 0, 0)
          assert.isFalse(tools?.measured, 'dry-run tokens are estimates')
        }

        const written = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(EvalReport))(yield* fs.readFileString(outcome.json))
        assert.strictEqual(written.results.length, outcome.report.results.length)
        const summary = yield* fs.readFileString(outcome.markdown)
        assert.include(summary, '| mode | success |')
        assert.include(summary, '| codemode | 8/8 |')
        assert.include(summary, '| tools | 8/8 |')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    suiteTimeout,
  )
})
