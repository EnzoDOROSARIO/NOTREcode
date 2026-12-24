// @vitest-environment happy-dom
import { assert, beforeEach, describe, it } from '@effect/vitest'
import { StripFold } from '../src/strip-fold.ts'

/** Owner 2026-12-23: a strip above the composer opened and closed by itself. Only a press moves it, per tab and thread. */
beforeEach(() => {
  StripFold.forgetPage()
  globalThis.localStorage.clear()
})

const at = (thread: string, panel = 'p1') => ({ panel, thread })

describe('the fold of a strip above the composer', () => {
  it('keeps the state it was first drawn in, whatever a later mount would start with', () => {
    assert.isTrue(StripFold.mount('subagents', [at('t1'), { ...at('t1'), turn: 'turn-1' }], true))
    assert.isTrue(StripFold.mount('subagents', [at('t1'), { ...at('t1'), turn: 'turn-2' }], false))
    assert.isTrue(StripFold.mount('subagents', [{ ...at('t1'), turn: 'turn-2' }], false), 'the turn keeps it once a newer one is the banner')
    assert.isFalse(StripFold.mount('subagents', [at('t2')], false), 'another thread has its own')
  })

  it('keeps a press across a reload, and only a press', () => {
    StripFold.mount('subagents', [at('drawn')], true)
    StripFold.press('subagents', [at('pressed')], false)
    StripFold.forgetPage()
    assert.isUndefined(StripFold.read('subagents', [at('drawn')]))
    assert.isFalse(StripFold.read('subagents', [at('pressed')]))
    assert.isUndefined(StripFold.read('goal', [at('pressed')]), 'each strip has its own')
  })

  it('keeps two tabs on one thread apart, after a reload too', () => {
    StripFold.press('subagents', [at('t1')], false)
    assert.isTrue(StripFold.mount('subagents', [at('t1', 'p2')], true))
    StripFold.forgetPage()
    assert.isFalse(StripFold.read('subagents', [at('t1')]))
    assert.isUndefined(StripFold.read('subagents', [at('t1', 'p2')]))
  })

  it('keeps the rows left open for the next mount, per tab, until a reload', () => {
    StripFold.keepRows('subagents', [at('t1'), { ...at('t1'), turn: 'turn-1' }], ['child-a'])
    assert.deepStrictEqual(StripFold.openRows('subagents', [at('t1'), { ...at('t1'), turn: 'turn-2' }]), ['child-a'])
    assert.deepStrictEqual(StripFold.openRows('subagents', [{ ...at('t1'), turn: 'turn-1' }]), ['child-a'])
    assert.deepStrictEqual(StripFold.openRows('subagents', [at('t1', 'p2')]), [])
    StripFold.keepRows('subagents', [at('t1')], [])
    assert.deepStrictEqual(StripFold.openRows('subagents', [at('t1')]), [], 'a closed row stays closed')
    StripFold.forgetPage()
    assert.deepStrictEqual(StripFold.openRows('subagents', [{ ...at('t1'), turn: 'turn-1' }]), [])
  })

  it('keeps the newest 200 presses', () => {
    for (let index = 0; index <= 200; index++) StripFold.press('queue', [at(`t${String(index)}`)], false)
    StripFold.forgetPage()
    assert.isUndefined(StripFold.read('queue', [at('t0')]))
    assert.isFalse(StripFold.read('queue', [at('t200')]))
  })
})
