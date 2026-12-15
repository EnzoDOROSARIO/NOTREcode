import { ApprovalRequired, InvalidInput, OperationDenied, OperationFailed, PlanDrift, ResolutionError } from '@notrecode/kernel/errors'
import { describe, expect, it } from '@effect/vitest'
import { errorHint, type HintChannel } from '../src/error-hints.ts'

const channels: ReadonlyArray<HintChannel> = ['cli', 'mcp', 'sdk']

/** Every kernel tag a call can fail with, without a hint of its own, so the table must answer. */
const hintless: ReadonlyArray<unknown> = [
  new OperationDenied({ operationId: 'notes.write', reason: 'no writes', by: 'guard/no-writes' }),
  new OperationDenied({ operationId: 'notes.write', reason: 'not exposed', by: 'transport' }),
  new ApprovalRequired({ operationId: 'notes.write', reason: 'writes need a person', by: 'approvals' }),
  new ResolutionError({ operationId: 'notes.write', kind: 'MissingImpl', involved: ['notes'], message: 'no impl' }),
  new InvalidInput({ operationId: 'notes.write', by: 'boundary', message: 'text is missing' }),
  new PlanDrift({ expected: 'a', actual: 'b', added: [], removed: ['notes'] }),
  new OperationFailed({ operationId: 'notes.write', error: { _tag: 'NoteMissing' } }),
]

/** A step someone can take: a backticked `notre` command, or an operation id a model or program calls. */
const namesACommand = /`notre [a-z]|\b[a-z]+\.[a-z][A-Za-z]+\b|connectLocal/u

describe('errorHint', () => {
  it.each(channels)('names a command for every hintless tag on %s', channel => {
    for (const error of hintless) {
      const hint = errorHint({ error, channel })
      expect(hint.trim(), JSON.stringify(error)).not.toBe('')
      expect(hint, JSON.stringify(error)).toMatch(namesACommand)
    }
  })

  it('lets the operation own hint win over the wire hint and the table', () => {
    const failed = new OperationFailed({ operationId: 'notes.write', error: { _tag: 'NoteMissing', hint: 'Create the note first.' }, hint: 'wire' })
    expect(errorHint({ error: failed, channel: 'cli' })).toBe('Create the note first.')
    expect(errorHint({ error: new OperationDenied({ operationId: 'x.y', reason: 'r', by: 'b', hint: 'Ask Ana.' }), channel: 'mcp' })).toBe('Ask Ana.')
  })

  it('speaks notre commands on the CLI and operation ids elsewhere', () => {
    const error = new ApprovalRequired({ operationId: 'notes.write', reason: 'writes', by: 'approvals' })
    expect(errorHint({ error, channel: 'cli' })).toContain('`notre runs approve')
    expect(errorHint({ error, channel: 'mcp' })).toContain('runs.approve')
  })

  it('answers a value that is no tagged error', () => {
    expect(errorHint({ error: 'boom', channel: 'sdk' })).toContain('Unexpected failure')
  })
})
