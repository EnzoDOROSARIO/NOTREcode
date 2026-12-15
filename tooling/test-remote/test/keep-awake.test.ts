import { assert, describe, it } from '@effect/vitest'
import { keepAwakeFor, keepAwakeWhy } from '../worker.ts'

/** The shard as the worker runs it: a program and its arguments, never a shell string. */
const shard = ['node', 'node_modules/vitest/vitest.mjs', 'run', '--project', 'system', '--maxWorkers=2']

describe('the machine a shard runs on', () => {
  it('holds Linux awake with systemd-inhibit, in front of the shard', () => {
    const plan = keepAwakeFor({ platform: 'linux', tools: { systemdInhibit: '/usr/bin/systemd-inhibit' }, shard })
    assert.equal(plan.kind, 'systemd-inhibit')
    assert.deepEqual(plan.argv, ['/usr/bin/systemd-inhibit', '--what=sleep:idle', '--who=notrecode', `--why=${keepAwakeWhy}`, '--mode=block', '--', ...shard])
    assert.include(plan.note, 'systemd-inhibit')
  })

  it('holds macOS awake with caffeinate, in front of the shard', () => {
    const plan = keepAwakeFor({ platform: 'darwin', tools: { caffeinate: '/usr/bin/caffeinate' }, shard })
    assert.equal(plan.kind, 'caffeinate')
    assert.deepEqual(plan.argv, ['/usr/bin/caffeinate', '-i', ...shard])
    assert.include(plan.note, 'caffeinate')
  })

  it('runs the shard directly when the machine has neither tool, and says so', () => {
    const plan = keepAwakeFor({ platform: 'linux', tools: {}, shard })
    assert.equal(plan.kind, 'none')
    assert.deepEqual(plan.argv, shard)
    assert.include(plan.note, 'no sleep inhibitor')
  })

  it('runs the shard directly when systemd-inhibit refuses the lock, and says so in one line', () => {
    const plan = keepAwakeFor({ platform: 'linux', tools: { systemdInhibit: '/usr/bin/systemd-inhibit', refused: true }, shard })
    assert.equal(plan.kind, 'none')
    assert.deepEqual(plan.argv, shard)
    assert.include(plan.note, 'refused')
    assert.notInclude(plan.note, '\n')
  })

  it('holds for exactly the shard: no timer and no watched pid, so it ends with the shard or its cancel', () => {
    for (const plan of [
      keepAwakeFor({ platform: 'linux', tools: { systemdInhibit: 'systemd-inhibit' }, shard }),
      keepAwakeFor({ platform: 'darwin', tools: { caffeinate: 'caffeinate' }, shard }),
    ]) {
      for (const arg of plan.argv) assert.notMatch(arg, /^(-t|-w|--time)/u)
      assert.isAbove(plan.argv.length, shard.length)
    }
  })
})
