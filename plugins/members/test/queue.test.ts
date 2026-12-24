import { assert, describe, it } from '@effect/vitest'
import type { Right } from '../src/contracts.ts'
import { type DecideOptions, defaultOperationRights, emptySnapshot, Policy, type Snapshot } from '../src/policy.ts'

const rightOf = new Map<string, Right>(Object.entries(defaultOperationRights))

/**
 * Multiplayer M9: while anyone's turn runs, a member's Enter queues for the agent. The thread's message queue is decided
 * on the thread like a send: reading it is `read`, adding, removing and moving a queued message is `queue`, and sending
 * one now (a steer, or a new turn) is `steer`; a member invitation's guest queues on its thread and nowhere else.
 */

const memberGuest: Snapshot = {
  ...emptySnapshot,
  threads: new Map([
    ['t1', { visibility: 'private', grants: [{ participant: 'guest:inv_m:*', rights: ['read', 'comment', 'queue', 'steer'], grantedBy: 'root', at: 0 }] }],
  ]),
}

const viewerGuest: Snapshot = {
  ...emptySnapshot,
  threads: new Map([['t1', { visibility: 'private', grants: [{ participant: 'guest:inv_v:*', rights: ['read'], grantedBy: 'root', at: 0 }] }]]),
}

const decide = (snapshot: Snapshot, subject: string, threadId: string, operation: string) => {
  const right = rightOf.get(operation)
  assert.isDefined(right, `${operation} is decided on its thread`)
  const options: DecideOptions = {
    snapshot,
    subject,
    installationOwners: new Set(['root']),
    thread: { id: threadId, project: null, createdBy: 'root' },
    project: null,
    defaultVisibility: 'private',
    operation,
    right: right ?? 'manage',
  }
  return Policy.decide(options).allowed
}

describe('the thread message queue under members (multiplayer M9)', () => {
  it('needs read to list, queue to add, remove, move and transfer, and steer to send now, pause and resume', () => {
    assert.deepStrictEqual(
      [
        'agent.queue.list',
        'agent.queue.add',
        'agent.queue.remove',
        'agent.queue.move',
        'agent.queue.transfer',
        'agent.queue.send',
        'agent.queue.sendAll',
        'agent.queue.pause',
        'agent.queue.resume',
      ].map(operation => rightOf.get(operation)),
      ['read', 'queue', 'queue', 'queue', 'queue', 'steer', 'steer', 'steer', 'steer'],
    )
  })

  it('a member guest queues on its thread and nowhere else; a viewer guest only reads the queue', () => {
    for (const operation of [
      'agent.queue.list',
      'agent.queue.add',
      'agent.queue.move',
      'agent.queue.remove',
      'agent.queue.transfer',
      'agent.queue.send',
      'agent.queue.sendAll',
      'agent.queue.pause',
      'agent.queue.resume',
    ]) {
      assert.isTrue(decide(memberGuest, 'guest:inv_m:1', 't1', operation), `${operation} on the invited thread`)
      assert.isFalse(decide(memberGuest, 'guest:inv_m:1', 't2', operation), `${operation} on another thread`)
    }
    assert.isTrue(decide(viewerGuest, 'guest:inv_v:1', 't1', 'agent.queue.list'))
    assert.isFalse(decide(viewerGuest, 'guest:inv_v:1', 't1', 'agent.queue.add'))
    assert.isFalse(decide(viewerGuest, 'guest:inv_v:1', 't1', 'agent.queue.pause'))
    assert.isFalse(decide(viewerGuest, 'guest:inv_v:1', 't1', 'agent.queue.resume'))
  })
})
