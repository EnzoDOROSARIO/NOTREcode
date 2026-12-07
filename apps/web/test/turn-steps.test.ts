import { assert, describe, it } from '@effect/vitest'
import type { AgentEvent } from '@maocode/agent-loop/contracts'
import type { RunEvent } from '@maocode/runs/contracts'
import { lifecycleStepOf, turnStepOf } from '../src/web/shell/turn-steps.ts'

/**
 * The turns a plugin's thread list follows (`@maocode/web-plugin/page-sources`): the shell reduces `agent.events` to what a
 * row needs, so the threads plugin reads no agent contract (agent-loop depends on threads).
 */
const event = (tag: 'StepStarted' | 'TurnFinished' | 'TextDelta' | 'ApprovalNeeded', step: number): AgentEvent =>
  tag === 'TextDelta'
    ? { _tag: 'TextDelta', runId: 'run-1', threadId: 'thread-1', step, delta: 'x' }
    : tag === 'StepStarted'
      ? { _tag: 'StepStarted', runId: 'run-1', threadId: 'thread-1', step }
      : tag === 'ApprovalNeeded'
        ? { _tag: 'ApprovalNeeded', runId: 'run-1', threadId: 'thread-1', step, callId: 'c1', reason: 'Write a file' }
        : { _tag: 'TurnFinished', runId: 'run-1', threadId: 'thread-1', step, stopReason: 'stop' }

describe('a turn step as the thread list reads it', () => {
  it('refreshes the list when a turn starts or finishes, not on every step', () => {
    assert.isTrue(turnStepOf(event('StepStarted', 1)).refresh, 'a new thread is listed while its first turn runs')
    assert.isFalse(turnStepOf(event('StepStarted', 2)).refresh)
    assert.isTrue(turnStepOf(event('TurnFinished', 3)).refresh)
    assert.isFalse(turnStepOf(event('TextDelta', 1)).refresh)
  })

  it('says what the row is doing: running, waiting on a person, or idle once the turn ended', () => {
    assert.deepStrictEqual(turnStepOf(event('TextDelta', 2)), { threadId: 'thread-1', state: 'running', refresh: false })
    assert.strictEqual(turnStepOf(event('ApprovalNeeded', 2)).state, 'waiting')
    assert.isNull(turnStepOf(event('TurnFinished', 2)).state)
  })

  // M6 leftover: the decision is in the run's lifecycle the moment it is made; the turn's next step can be a long tool away.
  it('stops waiting as soon as the approval is answered, by anyone', () => {
    const lifecycle = (state: 'running' | 'waitingApproval', answered?: { readonly kind: 'approve' | 'reject'; readonly by: string }): RunEvent => ({
      cursor: 7,
      runId: 'run-1',
      at: 0,
      event:
        answered === undefined
          ? { _tag: 'Lifecycle', state, reason: null, pendingApproval: null }
          : { _tag: 'Lifecycle', state, reason: null, pendingApproval: null, answered },
    })
    const threadOf = (runId: string) => (runId === 'run-1' ? 'thread-1' : undefined)
    assert.deepStrictEqual(lifecycleStepOf(lifecycle('running', { kind: 'approve', by: 'bea' }), threadOf), {
      threadId: 'thread-1',
      state: 'running',
      refresh: false,
    })
    assert.deepStrictEqual(lifecycleStepOf(lifecycle('running', { kind: 'reject', by: 'bea' }), threadOf)?.state, 'running')
    assert.isUndefined(lifecycleStepOf(lifecycle('running'), threadOf), 'a lifecycle change nobody answered is the turn’s own')
    assert.isUndefined(
      lifecycleStepOf({ ...lifecycle('running', { kind: 'approve', by: 'bea' }), runId: 'run-2' }, threadOf),
      'a run no turn on this page named',
    )
  })

  // Daily-drive: a stopped turn kept reading "Thinking", and an external turn (which published no TurnFinished) "running",
  // until a reload. A run that ends says so in its lifecycle whatever its runtime published.
  it('a run that ends without a TurnFinished (stopped, failed, an external CLI) leaves its row idle and reads the facts again', () => {
    const ended = (state: 'cancelled' | 'failed' | 'completed'): RunEvent => ({
      cursor: 9,
      runId: 'run-1',
      at: 0,
      event: { _tag: 'Lifecycle', state, reason: state === 'cancelled' ? 'stopped' : null, pendingApproval: null },
    })
    const threadOf = (runId: string) => (runId === 'run-1' ? 'thread-1' : undefined)
    for (const state of ['cancelled', 'failed', 'completed'] as const)
      assert.deepStrictEqual(lifecycleStepOf(ended(state), threadOf), { threadId: 'thread-1', state: null, refresh: true }, state)
  })
})
