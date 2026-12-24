import { assert, describe, it } from '@effect/vitest'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { childrenBrief } from '../src/children-brief.ts'

const lines = (output: ReadonlyArray<Record<string, string | number | boolean | null>>) =>
  (renderOutput({ spec: childrenBrief, output, now: 10 * 60_000 })?.lines ?? []).map(line => line.text)

describe('agent children --brief', () => {
  it('prints one line per child: what it does now, its route, its last step, what holds it and its answer', () => {
    const child = {
      threadId: 'aaaaaaaa-1111',
      runId: 'run-1',
      agent: 'worker',
      title: 'count the apples',
      depth: 1,
      parentThreadId: 'parent',
      task: 'Task: count apples',
      state: 'completed',
      reported: true,
      result: 'apples: 3\nthe rest of the report',
      triggerId: null,
      runState: 'running',
      account: 'claude-lm',
      model: 'claude-code/opus',
      lastMessageAt: 5 * 60_000,
      current: 'working',
      waitingOn: null,
      lastStepAt: 5 * 60_000,
      unreadMail: 0,
    }
    const [routed, unrouted] = lines([
      child,
      {
        ...child,
        threadId: 'bbbbbbbb-2222',
        account: null,
        model: null,
        current: 'waiting',
        waitingOn: 'Its quota to reset',
        lastStepAt: null,
        unreadMail: 2,
        result: null,
      },
    ])
    assert.match(routed ?? '', /^aaaaaaaa count the apples\s+working\s+claude-lm claude-code\/opus step 5m ago · apples: 3$/u)
    assert.match(unrouted ?? '', /^bbbbbbbb count the apples\s+waiting\s+- - step - · waits for: Its quota to reset · 2 unread · -$/u)
    assert.deepStrictEqual(lines([]), ['no subagent on this thread'])
  })
})
