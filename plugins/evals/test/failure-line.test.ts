import { assert, describe, it } from '@effect/vitest'
import { failureLine } from '../src/runner.ts'

describe('failureLine', () => {
  it('reads the message of an envelope printed after progress lines, as a failed CLI turn prints it', () => {
    const stderr = [
      '[run failed]',
      'run 4ddc: failed — ExternalAgentFailure: model not supported',
      JSON.stringify({
        schemaVersion: 1,
        ok: false,
        error: { code: 'operation_failed', message: 'the turn failed: model not supported', hint: 'Inspect it.' },
      }),
      '',
    ].join('\n')
    assert.strictEqual(failureLine(stderr), 'the turn failed: model not supported')
  })

  it('keeps the last line of plain text', () => {
    assert.strictEqual(failureLine('starting\nno such command\n'), 'no such command')
  })
})
