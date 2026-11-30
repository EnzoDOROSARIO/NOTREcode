import { describe, expect, it } from '@effect/vitest'
import type { AgentEvent } from '@maocode/agent-loop/contracts'
import type { Thread } from '@maocode/threads/contracts'
import { Option } from 'effect'
import { ThreadRow } from '../src/web/views/thread-list-helpers.ts'

const by = (id: string, installation: string | null): Thread['createdBy'] => ({ id, kind: 'human', installation })

const threadBy = (id: string, installation: string | null): Thread => ({
  id: `thread-${id}`,
  title: id,
  project: null,
  createdBy: by(id, installation),
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const event = (tag: 'StepStarted' | 'TurnFinished' | 'TextDelta', step: number): AgentEvent =>
  tag === 'TextDelta'
    ? { _tag: 'TextDelta', runId: 'run-1', threadId: 'thread-1', step, delta: 'x' }
    : tag === 'StepStarted'
      ? { _tag: 'StepStarted', runId: 'run-1', threadId: 'thread-1', step }
      : { _tag: 'TurnFinished', runId: 'run-1', threadId: 'thread-1', step, stopReason: 'stop' }

describe('thread list refresh', () => {
  it('refreshes when a turn starts or finishes, not on every step', () => {
    expect(ThreadRow.refreshesOn(event('StepStarted', 1)), 'a new thread is listed while its first turn runs').toBe(true)
    expect(ThreadRow.refreshesOn(event('StepStarted', 2))).toBe(false)
    expect(ThreadRow.refreshesOn(event('TurnFinished', 3))).toBe(true)
    expect(ThreadRow.refreshesOn(event('TextDelta', 1))).toBe(false)
  })
})

describe('thread row creator label', () => {
  it('names who started a thread when that is not the viewer, and nothing for the viewer itself', () => {
    const mine = threadBy('owner', null)
    const remote = threadBy('mac', null)
    const foreignInstall = threadBy('other-install', 'abc')
    expect(Option.isNone(ThreadRow.creator(mine, Option.some('owner'))), 'my own thread carries no label').toBe(true)
    expect(Option.getOrThrow(ThreadRow.creator(remote, Option.some('owner'))), 'someone else is named').toBe('mac')
    expect(Option.getOrThrow(ThreadRow.creator(foreignInstall, Option.some('owner'))), 'another installation is named').toBe('other-install')
    // A page that does not know who it is (the dev transport) labels only a thread from another installation.
    expect(Option.isNone(ThreadRow.creator(remote, Option.none())), 'no viewer: a bare participant is not enough').toBe(true)
    expect(Option.getOrThrow(ThreadRow.creator(foreignInstall, Option.none()))).toBe('other-install')
  })
})

describe('thread row unread badge', () => {
  it('never badges a thread that is open in a panel', () => {
    const unread = [{ thread: 'thread-1' }, { thread: 'thread-1' }, { thread: 'thread-2' }, { thread: null }]
    expect(ThreadRow.unreadCount(unread, 'thread-1', ['thread-1']), 'an open thread reads as read').toBe(0)
    expect(ThreadRow.unreadCount(unread, 'thread-2', ['thread-1'])).toBe(1)
    expect(ThreadRow.unreadCount(unread, 'thread-3', [])).toBe(0)
  })
})

it('a root project keeps a visible label', () => {
  expect(ThreadRow.projectGroups([{ ...threadBy('root', null), project: '/' }], [])[0]?.label).toBe('/')
})
