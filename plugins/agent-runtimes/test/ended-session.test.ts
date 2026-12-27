import { assert, it } from '@effect/vitest'
import { endedSession } from '../src/ended-session.ts'

const opened = { _tag: 'Opened', token: 'test' }
const line = { _tag: 'Line', seq: 1, text: 'answer' }
const ack = { _tag: 'Ack', seq: 1 }
const proof = { pid: 123, threadId: 'thread', keeperId: 'session-123' }
const exit = { _tag: 'Exit', exitCode: 0, signal: null, stderr: [], settled: proof }
const read = (...entries: readonly unknown[]) => endedSession(entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')

it('requires a complete acknowledged stream and affirmative keeper evidence', () => {
  assert.deepStrictEqual(read(opened, line, ack, exit), proof)
  for (const entries of [
    [opened, line, exit],
    [opened, line, ack, { ...exit, settled: undefined }],
    [opened, line, ack, exit, ack],
    [opened, line, ack, { ...line, seq: 2 }, exit],
    [opened, { ...line, seq: 2 }, { ...ack, seq: 2 }, exit],
    [opened, line, { ...ack, seq: 2 }, exit],
    [opened, line, {}, ack, exit],
  ])
    assert.isUndefined(read(...entries))
})
