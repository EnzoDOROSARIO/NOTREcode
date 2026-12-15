import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { threadPullRequestList, threadPullRequestOpen } from '../src/pull-request-contracts.ts'

const openInput = Schema.decodeUnknownSync(threadPullRequestOpen.input)

describe('thread pull request contracts', () => {
  it('requires the explicit opt-in field, with no default', () => {
    assert.throws(() => openInput({ thread: 't1', title: 'Publish the thread change' }))
    assert.throws(() => openInput({ thread: 't1', title: 'Publish the thread change', confirm: false }))
    assert.isTrue(openInput({ thread: 't1', title: 'Publish the thread change', confirm: true }).confirm)
  })

  it('requires a thread and a title, and refuses an empty branch', () => {
    assert.throws(() => openInput({ title: 'Publish', confirm: true }))
    assert.throws(() => openInput({ thread: 't1', title: '', confirm: true }))
    assert.throws(() => openInput({ thread: 't1', title: 'Publish', head: '', confirm: true }))
  })

  it('lists without any opt-in, because listing publishes nothing', () => {
    const listInput = Schema.decodeUnknownSync(threadPullRequestList.input)
    assert.strictEqual(listInput({ thread: 't1' }).thread, 't1')
    assert.throws(() => listInput({}))
  })
})
