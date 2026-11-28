import { assert, describe, it } from '@effect/vitest'
import { describeError } from '../src/web/errors.ts'

/** A decoded wire error as the transport sends it: a tag, its detail and the recovery hint. */
const wire = (fields: Readonly<Record<string, string>>) => fields

describe('describeError', () => {
  it('describes a wire error whose message is empty with the reason it carries', () => {
    assert.strictEqual(
      describeError(
        wire({ _tag: 'OperationDenied', message: '', reason: 'traces.list is not exposed to this caller', hint: 'ask the owner for the exposure' }),
      ),
      'OperationDenied: traces.list is not exposed to this caller — ask the owner for the exposure',
    )
  })

  it('keeps the message when one is there, and the reason under it', () => {
    assert.strictEqual(
      describeError(wire({ _tag: 'ResolutionError', message: 'no plugin serves it', reason: 'missing' })),
      'ResolutionError: no plugin serves it',
    )
  })

  it('says failed when neither a message nor a reason is there', () => {
    assert.strictEqual(describeError(wire({ _tag: 'OperationDenied', message: '', reason: '' })), 'OperationDenied: failed')
  })

  it('gives a first turn with no model a remedy this page can act on, not the CLI command the server hint names', () => {
    assert.strictEqual(
      describeError(
        wire({
          _tag: 'AgentModelMissing',
          message: 'failed',
          hint: 'Run `mao setup` to connect a model, or `mao config set agent-loop.defaultModel <provider/model>` (`mao models list` shows the ids); a call may also pass model.',
        }),
      ),
      'AgentModelMissing: no model is connected yet — connect one in Settings › Accounts, or run `mao setup` on the host',
    )
  })

  it('falls back to one line when the value is not a wire error', () => {
    assert.strictEqual(describeError(new Error('boom')), 'Request failed; retry, or reload the page.')
  })
})
