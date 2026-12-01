import { assert, describe, it } from '@effect/vitest'
import type { CheckDefinition, CheckResult, CheckRun } from '../src/contracts.ts'
import { ChecksModel } from '../src/model.ts'

/**
 * `ChecksModel.done` answers "are the checks required now passing on the current revision". Which checks are required is
 * read from the current declarations, not from the receipt: a check that became required must block even though the run
 * recorded it optional, and a demoted or removed check must stop blocking even though the run recorded it required.
 */

const result = (checkId: string, status: 'passed' | 'failed', required: boolean): CheckResult => ({
  checkId,
  label: checkId,
  status,
  required,
  exitCode: status === 'passed' ? 0 : 1,
  startedAt: 0,
  durationMs: 1,
  output: '',
  tests: null,
})

const run = (results: ReadonlyArray<CheckResult>): CheckRun => ({
  id: 'r1',
  threadId: null,
  root: '/w',
  revision: 'rev1',
  trigger: 'manual',
  by: 'alice',
  startedAt: 0,
  durationMs: 1,
  status: 'failed',
  skipped: [],
  summary: 's',
  results,
})

const declared = (...checks: ReadonlyArray<CheckDefinition>): ReadonlyArray<CheckDefinition> => checks

describe('done reads which checks are required now', () => {
  it('a failed check that became required blocks done', () => {
    const verdict = ChecksModel.done({
      declared: declared({ id: 'lint', command: 'true', required: true }, { id: 'test', command: 'true' }),
      run: run([result('lint', 'failed', false), result('test', 'passed', true)]),
      currentRevision: 'rev1',
      threadId: null,
    })
    assert.strictEqual(verdict.done, false)
    assert.include(verdict.reason, 'lint failed')
  })

  it('a failed check demoted to optional no longer blocks done', () => {
    const verdict = ChecksModel.done({
      declared: declared({ id: 'lint', command: 'true', required: false }, { id: 'test', command: 'true' }),
      run: run([result('lint', 'failed', true), result('test', 'passed', true)]),
      currentRevision: 'rev1',
      threadId: null,
    })
    assert.strictEqual(verdict.done, true)
  })

  it('a failed check no longer declared is ignored', () => {
    const verdict = ChecksModel.done({
      declared: declared({ id: 'test', command: 'true' }),
      run: run([result('old', 'failed', true), result('test', 'passed', true)]),
      currentRevision: 'rev1',
      threadId: null,
    })
    assert.strictEqual(verdict.done, true)
  })

  it('a passing receipt on another revision stays stale', () => {
    const verdict = ChecksModel.done({
      declared: declared({ id: 'test', command: 'true' }),
      run: run([result('test', 'passed', true)]),
      currentRevision: 'rev2',
      threadId: null,
    })
    assert.strictEqual(verdict.done, false)
    assert.strictEqual(verdict.freshness, 'stale')
  })
})
