import { assert, describe, it } from '@effect/vitest'
import { HeavyRuns } from '@notrecode/host'

/** The two kernel files as Linux writes them, for a machine of 16 GB with 16 GB of swap. */
const reading = (input: { readonly stalled: number; readonly availableMb: number; readonly swapUsedMb?: number }) => ({
  pressure: `some avg10=${input.stalled.toFixed(2)} avg60=8.40 avg300=12.41 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=1\n`,
  meminfo: [
    'MemTotal:       16313344 kB',
    `MemAvailable:   ${input.availableMb * 1024} kB`,
    `SwapTotal:      ${16_000 * 1024} kB`,
    `SwapFree:       ${(16_000 - (input.swapUsedMb ?? 0)) * 1024} kB`,
    '',
  ].join('\n'),
})

const short = (input: Parameters<typeof reading>[0]) => HeavyRuns.linuxPressure(reading(input)).pressure

describe('when a Linux machine is short of memory', () => {
  it('is when programs stall and little is available', () => {
    assert.isTrue(short({ stalled: 30, availableMb: 2000 }))
    assert.isTrue(short({ stalled: 10.01, availableMb: 4499 }))
    assert.isTrue(short({ stalled: 60, availableMb: 300, swapUsedMb: 16_000 }))
  })

  it('is not while enough is available, however much programs stall', () => {
    // Read on a 16 GB machine on 2026-12-24, with a landing gate running.
    assert.isFalse(short({ stalled: 31.6, availableMb: 9024, swapUsedMb: 6560 }))
    assert.isFalse(short({ stalled: 11.62, availableMb: 8371, swapUsedMb: 5179 }))
    assert.isFalse(short({ stalled: 30, availableMb: 4500 }))
  })

  it('is not because swap is used, nor because little is available and nothing waits', () => {
    assert.isFalse(short({ stalled: 0, availableMb: 9000, swapUsedMb: 15_000 }))
    assert.isFalse(short({ stalled: 10, availableMb: 2000, swapUsedMb: 15_000 }))
  })

  it('holds work back on a stall when the available memory cannot be read, and never on a stall it cannot read', () => {
    const { pressure, meminfo } = reading({ stalled: 30, availableMb: 2000 })
    assert.isTrue(HeavyRuns.linuxPressure({ pressure, meminfo: '' }).pressure)
    assert.isFalse(HeavyRuns.linuxPressure({ pressure: '', meminfo }).pressure)
  })

  it('says the numbers it judged by', () => {
    assert.strictEqual(
      HeavyRuns.linuxPressure(reading({ stalled: 30, availableMb: 2000, swapUsedMb: 8000 })).outcome,
      'programs waited for memory 30% of the last 10 s, 2000 MB available, swap used 50%',
    )
  })
})

describe('what a Mac says about its cores and memory', () => {
  const lines = ['hw.ncpu: 10', 'kern.memorystatus_vm_pressure_level: 1', 'vm.swapusage: total = 2048.00M  used = 512.00M  free = 1536.00M  (encrypted)']
  const [cores = '', level = '', swap = ''] = lines

  it('reads the three values of one answer', () => {
    assert.deepStrictEqual(HeavyRuns.macMachine(lines.join('\n')), {
      cores: 10,
      pressure: false,
      outcome: 'memory pressure level 1, swap used 25%',
    })
  })

  it('is short of memory at a warning level, or with most of its swap used', () => {
    assert.isTrue(HeavyRuns.macMachine([cores, 'kern.memorystatus_vm_pressure_level: 2', swap].join('\n')).pressure)
    assert.isTrue(HeavyRuns.macMachine([cores, level, 'vm.swapusage: total = 1000.00M  used = 760.00M  free = 240.00M'].join('\n')).pressure)
  })

  it('says which value is missing, and reads the others as they are', () => {
    assert.deepStrictEqual(HeavyRuns.macMachine([cores, swap].join('\n')), {
      cores: 10,
      pressure: false,
      outcome: 'memory pressure level unknown, swap used 25%',
    })
    assert.deepStrictEqual(HeavyRuns.macMachine([level, 'vm.swapusage: unreadable'].join('\n')), {
      cores: 1,
      pressure: false,
      outcome: 'memory pressure level 1, swap used unknown',
    })
    assert.deepStrictEqual(HeavyRuns.macMachine(''), { cores: 1, pressure: false, outcome: 'memory pressure level unknown, swap used unknown' })
  })
})
