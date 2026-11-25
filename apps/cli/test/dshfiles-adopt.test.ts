import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { type CliResult, recordOutput, runCliIn, scratch } from './harness.ts'

const vitestReport = [
  ' FAIL  |unit| src/math.test.ts > math > rounds half up',
  'AssertionError: expected 2 to be 3 // Object.is equality',
  ' ❯ src/math.test.ts:7:20',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 1 passed (2)',
].join('\n')

/**
 * The dshfiles items adopted in plans/23 on the CLI channel: project checks (declared, run, receipts, "done"), the
 * ask-the-user tool and the turn summary, each through its generated `mao` command, recorded under apps/cli/artifacts/
 * with `MAOCODE_SCREENSHOTS=1`.
 */
describe('mao checks, questions, turns: adopted from dshfiles', () => {
  it.live(
    'declare checks, run them, read the receipt and the done verdict; ask a question that expires; summarize turns',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const record = (name: string, args: ReadonlyArray<string>, result: CliResult) =>
          recordOutput({
            name,
            command: `mao ${args.map(arg => (/[\s[{"]/.test(arg) ? `'${arg}'` : arg)).join(' ')}`.replaceAll(dirs.root, '<tmp>'),
            text: `${result.output}${result.failure === undefined ? '' : `error: ${result.failure.message}\nhint: ${result.failure.hint}\n[exit ${result.exitCode}]\n`}`,
            replace: [[dirs.root, '<tmp>']],
          })
        const step = (name: string, ...args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* mao(...args)
            assert.isTrue(result.success, `${args.join(' ')}\n${result.output}${result.failure?.message ?? ''}`)
            yield* record(name, args, result)
            return result
          })

        yield* mao('plugins', 'enable', 'project-checks')
        const empty = yield* step('checks-none', 'checks', 'list')
        assert.include(empty.output, 'no checks declared')
        yield* step(
          'checks-declare',
          'config',
          'set',
          'project-checks.checks',
          JSON.stringify([
            { id: 'typecheck', command: '/bin/sh', args: ['-c', 'echo "0 errors"'] },
            { id: 'test', label: 'Unit tests', command: '/bin/sh', args: ['-c', 'printf "%s\\n" "$1"; exit 1', 'sh', vitestReport] },
          ]),
        )
        const listed = yield* step('checks-list', 'checks', 'list')
        assert.include(listed.output, 'typecheck')
        const ran = yield* step('checks-run', 'checks', 'run', '--thread', 't1')
        assert.include(ran.output, 'failed · 1/2 passed · Unit tests failed (exit 1)')
        assert.include(ran.output, 'tests 1/2 passed')
        const done = yield* step('checks-done', 'checks', 'done', '--thread', 't1')
        assert.include(done.output, 'not done')
        yield* step('checks-runs', 'checks', 'runs', '--thread', 't1')

        const asked = yield* step('questions-ask-expired', 'questions', 'ask', 'Ship the release today?', '--timeout-seconds', '1', '--thread', 't1')
        assert.include(asked.output, 'expired')
        const pending = yield* step('questions-list', 'questions', 'list')
        assert.include(pending.output, 'no pending questions')

        const turns = yield* step('turns-summary', 'turns', 'summary', 't1')
        assert.include(turns.output, 'no agent turns in this thread yet')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Ten commands, each booting the CLI runtime in-process; one question waits out its 1 s timeout on purpose.
    60_000,
  )
})
