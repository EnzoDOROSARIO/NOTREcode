import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { SetupFirstVisit } from '../src/web/setup-first-visit.ts'

/**
 * Which visit opens the setup page by itself: the host machine's browser on a brand-new installation, until the
 * installation's `web.setupOpens` says it was left. The browser walk is `setup-first-visit.system.test.ts`.
 */
describe('the setup page opens by itself', () => {
  const fresh = { setting: 'first-visit', complete: false, threads: 0, remote: false, owner: true } as const

  it('on a brand-new installation’s first visit, the default included', () => {
    assert.isTrue(SetupFirstVisit.opens(fresh))
    assert.isTrue(SetupFirstVisit.opens({ ...fresh, setting: undefined }), 'an unset setting is its default')
  })

  it('never once left, nor once set up, nor once a thread exists, nor for another machine’s browser', () => {
    assert.isFalse(SetupFirstVisit.opens({ ...fresh, setting: 'never' }), 'skipped or finished')
    assert.isFalse(SetupFirstVisit.opens({ ...fresh, complete: true }), 'nothing left to set up')
    assert.isFalse(SetupFirstVisit.opens({ ...fresh, threads: 1 }), 'someone already uses it')
    assert.isFalse(SetupFirstVisit.opens({ ...fresh, remote: true }), 'its steps are the host’s own')
  })

  it('only for the owner: an invited guest never gets the installation’s first-run setup, even on this machine', () => {
    assert.isTrue(SetupFirstVisit.owner(Option.some('owner')), 'the installation’s own participant')
    assert.isFalse(SetupFirstVisit.owner(Option.some('guest:inv_a:1')), 'an invitation’s guest')
    assert.isFalse(SetupFirstVisit.owner(Option.none()), 'a page that does not know who it speaks for yet')
    assert.isFalse(SetupFirstVisit.opens({ ...fresh, owner: SetupFirstVisit.owner(Option.some('guest:inv_a:1')) }), 'a fresh installation, a guest’s visit')
  })
})
