import { assert, describe, it } from '@effect/vitest'
import { type PoolInput, planPool, type PoolItem } from '../src/pool.ts'

/**
 * The pool's guards, on their own: a person's pause, a full disk and an account with no room left refuse before the
 * arithmetic, each with its own word and its own line, and an item whose own start failed is left alone instead of being
 * tried again every few minutes.
 *
 * Pure, so it needs no session: the caller reads the pause, the disk, the account and the failures, and this decides.
 */

const item = (id: string, createdBy: PoolItem['createdBy'] = 'human', ask: string | null = null, waiting = false): PoolItem => ({
  id,
  createdBy,
  ask,
  waiting,
})

const request = (overrides: Partial<PoolInput> = {}): PoolInput => ({
  trigger: 'request',
  minimum: 12,
  maximum: null,
  occupied: 8,
  working: 8,
  cap: 6,
  load: 1,
  loadBelow: 14,
  paused: false,
  diskFreeBytes: 90_000_000_000,
  lowDiskBytes: 5_000_000_000,
  accountRoom: null,
  items: [item('item-0'), item('item-1')],
  ...overrides,
})

describe('a pause a person flipped', () => {
  it('starts nothing and says it is the pause', () => {
    const answer = planPool(request({ paused: true }))
    assert.deepStrictEqual(answer.start, [])
    assert.strictEqual(answer.idle, 'paused')
    assert.strictEqual(answer.words, 'The pool is paused: nothing starts on its own.')
  })

  it('is said before a disk that is also under its floor, and before the load', () => {
    assert.strictEqual(planPool(request({ paused: true, diskFreeBytes: 1_000_000_000, load: 99 })).idle, 'paused')
  })
})

describe('the disk the pool keeps free', () => {
  it('refuses under the floor, in the gigabytes a person reads', () => {
    const answer = planPool(request({ diskFreeBytes: 3_000_000_000, lowDiskBytes: 5_000_000_000 }))
    assert.deepStrictEqual(answer.start, [])
    assert.strictEqual(answer.idle, 'disk')
    assert.strictEqual(answer.words, '3 GB free of the 5 GB the pool keeps: nothing starts.')
  })

  it('starts above it', () => {
    assert.strictEqual(planPool(request({ diskFreeBytes: 9_000_000_000, lowDiskBytes: 5_000_000_000 })).idle, 'none')
  })

  it('reads a floor nobody set as no gate, and a disk nobody could read as no gate either', () => {
    assert.strictEqual(planPool(request({ diskFreeBytes: 1_000_000_000, lowDiskBytes: null })).idle, 'none')
    assert.strictEqual(planPool(request({ diskFreeBytes: null, lowDiskBytes: 5_000_000_000 })).idle, 'none')
  })
})

describe('an account that has no room left', () => {
  it('refuses, and says no account has room', () => {
    const answer = planPool(request({ accountRoom: false }))
    assert.deepStrictEqual(answer.start, [])
    assert.strictEqual(answer.idle, 'accounts')
    assert.strictEqual(answer.words, 'No account has room left before it fills: nothing starts.')
  })

  it('counts a read nobody answered as no guard', () => {
    assert.strictEqual(planPool(request({ accountRoom: null })).idle, 'none')
    assert.strictEqual(planPool(request({ accountRoom: true })).idle, 'none')
  })
})

describe('an item whose own start failed', () => {
  it('takes no place, and the line names how many wait', () => {
    const answer = planPool(request({ items: [item('item-0', 'human', null, true), item('item-1', 'human', null, true)] }))
    assert.deepStrictEqual(answer.start, [])
    assert.strictEqual(answer.idle, 'blocked')
    assert.strictEqual(answer.words, '2 ready items wait after a failed start: they are left alone until a person starts one.')
  })

  it('leaves the items that did not fail in the queue, in their own order', () => {
    const answer = planPool(request({ items: [item('item-0', 'human', null, true), item('item-1'), item('item-2')], minimum: 10, working: 9 }))
    assert.deepStrictEqual(answer.start, ['item-1'])
  })

  it('never starts a waiting item, whatever the deficit and the cap say', () => {
    const answer = planPool(request({ items: [item('item-0', 'human', null, true)], minimum: 12, working: 0, cap: 6 }))
    assert.deepStrictEqual(answer.start, [])
  })
})
