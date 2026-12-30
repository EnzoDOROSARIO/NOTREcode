import { assert, describe, it } from '@effect/vitest'
import { MachineReads } from '../src/os-absent.ts'

const { cpus, freemem, getPriority, hostname, loadavg, networkInterfaces, totalmem } = MachineReads

// What a Worker build answers for `#os`; the Host adapter reads each answer as unknown, never as a measured zero load.
describe('Host os answers in a Worker', () => {
  it('lists no addresses', () => {
    assert.deepStrictEqual(Object.values(networkInterfaces()), [])
  })

  it('reports no load, memory, CPU counters or name, so each read comes back unknown', () => {
    const [one] = loadavg()
    assert.isUndefined(one)
    assert.strictEqual(totalmem(), 0)
    assert.strictEqual(freemem(), 0)
    assert.deepStrictEqual(cpus(), [])
    assert.strictEqual(hostname(), '')
  })

  it('refuses a process priority, which the adapter reads as unknown niceness', () => {
    assert.throws(() => getPriority(1), /no process priorities/)
  })
})
