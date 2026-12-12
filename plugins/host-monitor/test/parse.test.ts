import { assert, describe, it } from '@effect/vitest'
import { HostParse } from '../src/parse.ts'

describe('host-monitor parsers', () => {
  it('reads ps rows: pid, parent, cpu, resident memory, cpu time and the command line with its spaces', () => {
    const text = [
      '    1     0   0.3  12345     0:12.34 Ss   /sbin/launchd',
      '  812     1  12.5 204800    1:02:03 S+   notre serve :7340',
      '  900   812  99.9   1024 2-01:00:00 R    /usr/local/bin/claude --print --output-format stream-json',
      // An ended child its parent has not reaped yet (macOS `(node)` or `<defunct>`, Linux `[node] <defunct>`): no
      // memory, nothing running, so no row.
      '  913   812   0.0      0    0:00.00 Z    (node)',
      '  914   812   0.0      0    0:00.00 Z    [node] <defunct>',
      '  915   812   0.0      0    0:00.00 E    (node)',
      'garbage line',
    ].join('\n')
    const rows = HostParse.ps(text)
    assert.strictEqual(rows.length, 3)
    assert.deepStrictEqual(rows[1], { pid: 812, ppid: 1, cpuPercent: 12.5, memoryBytes: 204800 * 1024, cpuTimeMs: 3_723_000, command: 'notre serve :7340' })
    assert.strictEqual(rows[0]?.cpuTimeMs, 12_340)
    assert.strictEqual(rows[2]?.cpuTimeMs, 176_400_000)
    assert.strictEqual(rows[2]?.command, '/usr/local/bin/claude --print --output-format stream-json')
  })

  it('names a process by its program, keeping a notre title whole', () => {
    assert.strictEqual(HostParse.programName('/usr/local/bin/claude --print'), 'claude')
    assert.strictEqual(HostParse.programName('notre serve :7340'), 'notre serve :7340')
    assert.strictEqual(HostParse.programName('node /x/node_modules/vitest/vitest.mjs run'), 'node')
  })

  it('reads memory used as active + wired + compressed pages on macOS, as Activity Monitor does', () => {
    const vmStat = [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages free:                               10000.',
      'Pages active:                            100000.',
      'Pages inactive:                           90000.',
      'Pages wired down:                         50000.',
      'Pages occupied by compressor:             25000.',
    ].join('\n')
    assert.strictEqual(HostParse.vmStatUsed(vmStat), (100000 + 50000 + 25000) * 16384)
    assert.strictEqual(HostParse.vmStatUsed('nonsense'), undefined)
  })

  it('reads MemTotal and MemAvailable from /proc/meminfo', () => {
    const meminfo = 'MemTotal:       16000000 kB\nMemFree:         1000000 kB\nMemAvailable:    6000000 kB\n'
    assert.deepStrictEqual(HostParse.meminfo(meminfo), { totalBytes: 16000000 * 1024, availableBytes: 6000000 * 1024 })
    assert.strictEqual(HostParse.meminfo('MemTotal: 1 kB'), undefined)
  })

  it('reads the three load averages on both platforms', () => {
    assert.deepStrictEqual(HostParse.loadavg('{ 1.23 4.56 7.89 }'), [1.23, 4.56, 7.89])
    assert.deepStrictEqual(HostParse.loadavg('0.12 0.34 0.56 1/234 5678'), [0.12, 0.34, 0.56])
    assert.strictEqual(HostParse.loadavg(''), undefined)
  })

  it('reads busy and total jiffies from the first /proc/stat line', () => {
    const stat = 'cpu  100 10 50 800 40 0 0 0 0 0\ncpu0 1 1 1 1 1 0 0 0 0 0\n'
    // idle (800) and iowait (40) are not busy.
    assert.deepStrictEqual(HostParse.procStat(stat), { busy: 160, total: 1000 })
  })

  it('sums received and sent bytes over every interface but loopback', () => {
    const netDev = [
      'Inter-|   Receive                                                |  Transmit',
      ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
      '    lo: 9999 1 0 0 0 0 0 0 9999 1 0 0 0 0 0 0',
      '  eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0',
      ' wlan0:500 5 0 0 0 0 0 0 700 7 0 0 0 0 0 0',
    ].join('\n')
    assert.deepStrictEqual(HostParse.netDev(netDev), { receivedBytes: 1500, sentBytes: 2700 })
    const netstat = [
      'Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
      'lo0        16384 <Link#1>                        100     0      9999      100     0      9999     0',
      'lo0        16384 127           127.0.0.1         100     -      9999      100     -      9999     -',
      'en0        1500  <Link#11>   aa:bb:cc:dd:ee:ff   300     0      4000      200     0      3000     0',
      'en0        1500  192.168.1     192.168.1.44      300     -      4000      200     -      3000     -',
      'utun0      1380  <Link#20>                        10     0       100       10     0       50     0',
    ].join('\n')
    assert.deepStrictEqual(HostParse.netstat(netstat), { receivedBytes: 4100, sentBytes: 3050 })
  })

  it('reads total and available bytes of a volume from df -P -k', () => {
    const df = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 1000000 400000 600000 40% /System/Volumes/Data\n'
    assert.deepStrictEqual(HostParse.df(df), { totalBytes: 1000000 * 1024, availableBytes: 600000 * 1024 })
  })
})
