import { assert, describe, it } from '@effect/vitest'
import { lostSessionIn } from '../src/lost-session.ts'

describe('a missing CLI session on resume', () => {
  it('recognizes each CLI wording for a session it no longer holds', () => {
    assert.isTrue(lostSessionIn('No conversation found with session ID: abc-123'))
    assert.isTrue(lostSessionIn('Error: thread not found: 0199a1b2'))
    assert.isTrue(lostSessionIn('No rollout found for thread id 0199a1b2'))
    assert.isTrue(lostSessionIn('codex app-server refused thread/fork: turn not found: 0199a1b2'))
    assert.isTrue(lostSessionIn('{"type":"error","error":{"message":"Session not found: ses_42"}}'))
    assert.isTrue(lostSessionIn('Error: No session found with id sess-7'))
    assert.isTrue(lostSessionIn('The session does not exist.'))
    assert.isFalse(lostSessionIn('the model answered normally'))
    assert.isFalse(lostSessionIn('a session was started'))
  })
})
