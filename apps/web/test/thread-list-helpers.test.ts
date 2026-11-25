import { describe, expect, it } from '@effect/vitest'
import type { AgentEvent } from '@maocode/agent-loop/contracts'
import { listRefreshesOn, unreadCountFor } from '../src/web/views/thread-list-helpers.ts'

const event = (tag: 'StepStarted' | 'TurnFinished' | 'TextDelta', step: number): AgentEvent =>
  tag === 'TextDelta'
    ? { _tag: 'TextDelta', runId: 'run-1', threadId: 'thread-1', step, delta: 'x' }
    : tag === 'StepStarted'
      ? { _tag: 'StepStarted', runId: 'run-1', threadId: 'thread-1', step }
      : { _tag: 'TurnFinished', runId: 'run-1', threadId: 'thread-1', step, stopReason: 'stop' }

describe('thread list refresh', () => {
  it('refreshes when a turn starts or finishes, not on every step', () => {
    expect(listRefreshesOn(event('StepStarted', 1)), 'a new thread is listed while its first turn runs').toBe(true)
    expect(listRefreshesOn(event('StepStarted', 2))).toBe(false)
    expect(listRefreshesOn(event('TurnFinished', 3))).toBe(true)
    expect(listRefreshesOn(event('TextDelta', 1))).toBe(false)
  })
})

describe('thread row unread badge', () => {
  it('never badges a thread that is open in a panel', () => {
    const unread = [{ thread: 'thread-1' }, { thread: 'thread-1' }, { thread: 'thread-2' }, { thread: null }]
    expect(unreadCountFor(unread, 'thread-1', ['thread-1']), 'an open thread reads as read').toBe(0)
    expect(unreadCountFor(unread, 'thread-2', ['thread-1'])).toBe(1)
    expect(unreadCountFor(unread, 'thread-3', [])).toBe(0)
  })
})
