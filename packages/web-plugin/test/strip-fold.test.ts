// @vitest-environment happy-dom
import { assert, beforeEach, describe, it } from '@effect/vitest'
import { StripFold } from '../src/strip-fold.ts'

/** Owner 2026-12-23: a strip above the composer opened and closed by itself. Only a press moves it, per thread. */
beforeEach(() => {
  StripFold.forgetPage()
  globalThis.localStorage.clear()
})

describe('the fold of a strip above the composer', () => {
  it('keeps the state it was first drawn in, whatever a later mount would start with', () => {
    assert.isTrue(StripFold.mount('subagents', ['t1', 't1/turn-1'], true))
    assert.isTrue(StripFold.mount('subagents', ['t1', 't1/turn-2'], false))
    assert.isTrue(StripFold.mount('subagents', ['t1/turn-2'], false), 'the turn keeps it once a newer one is the banner')
    assert.isFalse(StripFold.mount('subagents', ['t2'], false), 'another thread has its own')
  })

  it('keeps a press across a reload, and only a press', () => {
    StripFold.mount('subagents', ['drawn'], true)
    StripFold.press('subagents', ['pressed'], false)
    StripFold.forgetPage()
    assert.isUndefined(StripFold.read('subagents', ['drawn']))
    assert.isFalse(StripFold.read('subagents', ['pressed']))
    assert.isUndefined(StripFold.read('goal', ['pressed']), 'each strip has its own')
  })

  it('keeps the newest 200 presses', () => {
    for (let index = 0; index <= 200; index++) StripFold.press('queue', [`t${String(index)}`], false)
    StripFold.forgetPage()
    assert.isUndefined(StripFold.read('queue', ['t0']))
    assert.isFalse(StripFold.read('queue', ['t200']))
  })
})
