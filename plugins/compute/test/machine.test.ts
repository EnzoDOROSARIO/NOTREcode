import { assert, describe, it } from '@effect/vitest'
import { MachineLifecycle } from '../src/machine.ts'

/** A machine that finished provisioning: requested → booting → enrolling → ready. */
const ready = () => {
  const created = MachineLifecycle.initial('m1')
  const booting = MachineLifecycle.apply(created.persisted, { type: 'boot' })
  const enrolling = MachineLifecycle.apply(booting.persisted, { type: 'booted', handle: '/tmp/m1' })
  return MachineLifecycle.apply(enrolling.persisted, { type: 'joined', workerId: 'm1' })
}

describe('the compute machine lifecycle', () => {
  it('marks a ready machine unhealthy when the health probe misses, returns it to ready when it answers, and ignores a repeat', () => {
    const started = ready()
    assert.strictEqual(started.view.state, 'ready')
    const unhealthy = MachineLifecycle.apply(started.persisted, { type: 'unhealthy', reason: 'health probe missed 2 times in a row' })
    assert.deepStrictEqual([unhealthy.view.state, unhealthy.view.reason, unhealthy.accepted], ['unhealthy', 'health probe missed 2 times in a row', true])
    const repeated = MachineLifecycle.apply(unhealthy.persisted, { type: 'unhealthy', reason: 'again' })
    assert.deepStrictEqual([repeated.view.state, repeated.accepted], ['unhealthy', false], 'another miss changes nothing')
    const healthy = MachineLifecycle.apply(unhealthy.persisted, { type: 'healthy' })
    assert.deepStrictEqual([healthy.view.state, healthy.view.reason, healthy.accepted], ['ready', null, true])
    assert.isFalse(MachineLifecycle.apply(healthy.persisted, { type: 'healthy' }).accepted, 'a ready machine accepts no healthy event')
  })

  it('keeps an unhealthy machine releasing like any live machine, and not final', () => {
    const unhealthy = MachineLifecycle.apply(ready().persisted, { type: 'unhealthy', reason: 'down' })
    assert.isFalse(MachineLifecycle.isFinal('unhealthy'))
    const draining = MachineLifecycle.apply(unhealthy.persisted, { type: 'drain', reason: 'idle for 600000 ms (TTL 600000 ms)' })
    assert.strictEqual(draining.view.state, 'draining')
    assert.strictEqual(MachineLifecycle.apply(draining.persisted, { type: 'destroyed' }).view.state, 'released')
    assert.strictEqual(MachineLifecycle.apply(unhealthy.persisted, { type: 'fail', reason: 'gone' }).view.state, 'failed')
  })

  it('never reaches unhealthy before ready', () => {
    const created = MachineLifecycle.initial('m2')
    assert.isFalse(MachineLifecycle.apply(created.persisted, { type: 'unhealthy', reason: 'too early' }).accepted)
  })
})
