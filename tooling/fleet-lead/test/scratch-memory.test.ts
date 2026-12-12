import { describe, expect, it } from 'vitest'
import { parseSmapsRollup, parseStat, parseStatus, renderReport, selectOwned, totalsOf, type ProcessMemory } from '../measure-scratch-memory.ts'

/**
 * Synthetic `/proc` rows: nothing here spawns a process or reads a real `/proc`, so the selection rule and the totals are
 * the only things under test. The fixtures below are shaped like the kernel writes them, including the display names a
 * name-based selection would mistake for one process.
 */

/** `/proc/<pid>/stat` for one row: `comm` may hold spaces and parentheses, which is why the last `)` is the boundary. */
const stat = (row: { pid: number; ppid: number; startTime: number; name: string }) =>
  `${row.pid} (${row.name}) S ${row.ppid} ${row.pid} ${row.pid} 0 -1 4194560 1000 0 0 0 5 3 0 0 20 0 12 0 ${row.startTime} 123456789 1024 18446744073709551615\n`

const status = (row: { pid: number; ppid: number; name: string; rssKb: number | null }) =>
  [
    `Name:\t${row.name}`,
    'Umask:\t0022',
    `Tgid:\t${row.pid}`,
    `Pid:\t${row.pid}`,
    `PPid:\t${row.ppid}`,
    'VmPeak:\t 1048576 kB',
    ...(row.rssKb === null ? [] : [`VmRSS:\t   ${row.rssKb} kB`]),
    `Threads:\t9`,
  ].join('\n')

const rollup = (row: { rssKb: number | null; pssKb: number | null; pssAnonKb?: number | null; pssFileKb?: number | null }) =>
  [
    ...(row.rssKb === null ? [] : [`Rss:              ${row.rssKb} kB`]),
    ...(row.pssKb === null ? [] : [`Pss:              ${row.pssKb} kB`]),
    ...(row.pssAnonKb === undefined || row.pssAnonKb === null ? [] : [`Pss_Anon:         ${row.pssAnonKb} kB`]),
    ...(row.pssFileKb === undefined || row.pssFileKb === null ? [] : [`Pss_File:         ${row.pssFileKb} kB`]),
    'Swap:             4 kB',
  ].join('\n')

const memory = (row: { pid: number; ppid: number; startTime: number; name: string; rssKb: number | null; pssKb: number | null }): ProcessMemory => ({
  stat: { pid: row.pid, ppid: row.ppid, startTime: row.startTime, name: row.name },
  rssBytes: row.rssKb === null ? null : row.rssKb * 1024,
  pssBytes: row.pssKb === null ? null : row.pssKb * 1024,
})

describe('proc parsers', () => {
  it('reads a stat row whose comm holds spaces and parentheses', () => {
    expect(parseStat(stat({ pid: 4231, ppid: 1, startTime: 918_273, name: 'notre serve (x)' }))).toStrictEqual({
      pid: 4231,
      ppid: 1,
      startTime: 918_273,
      name: 'notre serve (x)',
    })
  })

  it('refuses a stat row it cannot read rather than inventing a process', () => {
    expect(parseStat('')).toBeUndefined()
    expect(parseStat('4231 (notre) S 1')).toBeUndefined()
    expect(parseStat('not a stat row')).toBeUndefined()
  })

  it('reads name, parent and RSS from status, and keeps a missing VmRSS unknown', () => {
    expect(parseStatus(status({ pid: 4231, ppid: 1, name: 'notre serve', rssKb: 120_000 }))).toStrictEqual({
      name: 'notre serve',
      ppid: 1,
      rssBytes: 120_000 * 1024,
    })
    expect(parseStatus(status({ pid: 4231, ppid: 1, name: 'notre serve', rssKb: null }))?.rssBytes).toBeNull()
    expect(parseStatus('Name:\tnotre\n')).toBeUndefined()
  })

  it('keeps a PSS the kernel withheld unknown, never zero', () => {
    expect(parseSmapsRollup(rollup({ rssKb: 4096, pssKb: 2048, pssAnonKb: 1024, pssFileKb: 1024 }))).toStrictEqual({
      rssBytes: 4096 * 1024,
      pssBytes: 2048 * 1024,
      pssAnonBytes: 1024 * 1024,
      pssFileBytes: 1024 * 1024,
    })
    // A `/proc/<pid>/smaps_rollup` this user may not read arrives either as no text at all or as the rows that leak no
    // page mapping: both leave PSS unknown, because a zero would claim the process holds no shared memory.
    const withheld = parseSmapsRollup(rollup({ rssKb: 4096, pssKb: null }))
    expect(withheld.rssBytes).toBe(4096 * 1024)
    expect(withheld.pssBytes).toBeNull()
    expect(parseSmapsRollup('')).toStrictEqual({ rssBytes: null, pssBytes: null, pssAnonBytes: null, pssFileBytes: null })
  })
})

describe('owned selection', () => {
  // The daemon this harness spawned, its child and grandchild, a process whose display name is identical but which is
  // not in the tree, and the previous holder of the daemon's pid (a reused pid) together with the child that outlived it.
  const daemon = { pid: 4231, ppid: 1, startTime: 918_273, name: 'notre serve' }
  const child = { pid: 4240, ppid: 4231, startTime: 918_300, name: 'node' }
  const grandchild = { pid: 4241, ppid: 4240, startTime: 918_310, name: 'sh' }
  const outsider = { pid: 4300, ppid: 1, startTime: 900_000, name: 'notre serve' }
  const previousDaemon = { pid: 4231, ppid: 1, startTime: 500_000, name: 'notre serve' }
  const previousChild = { pid: 4232, ppid: 4231, startTime: 500_100, name: 'node' }
  const rows = [grandchild, previousChild, outsider, child, previousDaemon, daemon]

  it('takes the daemon, its child and its grandchild and nothing else', () => {
    expect(selectOwned({ pid: 4231, startTime: 918_273 }, rows).map(row => row.pid)).toStrictEqual([4231, 4240, 4241])
  })

  it('leaves out an identical display name and the child of the pid it reused', () => {
    const picked = selectOwned({ pid: 4231, startTime: 918_273 }, rows)
    expect(picked.map(row => row.pid)).not.toContain(4300)
    expect(picked.map(row => row.pid)).not.toContain(4232)
    // The name alone cannot separate the two daemons: only the start identity can.
    expect(
      rows
        .filter(row => row.name === 'notre serve')
        .map(row => row.pid)
        .sort(),
    ).toStrictEqual([4231, 4231, 4300])
  })

  it('selects nothing when the daemon this harness recorded is already gone', () => {
    expect(selectOwned({ pid: 4231, startTime: 999_999 }, rows)).toStrictEqual([])
    expect(selectOwned({ pid: 9999, startTime: 1 }, rows)).toStrictEqual([])
  })
})

describe('totals', () => {
  const rows: ReadonlyArray<ProcessMemory> = [
    memory({ pid: 4231, ppid: 1, startTime: 918_273, name: 'notre serve', rssKb: 120_000, pssKb: 80_000 }),
    memory({ pid: 4240, ppid: 4231, startTime: 918_300, name: 'node', rssKb: 60_000, pssKb: 30_000 }),
    // Permission withheld: this process's PSS is unknown, and an unknown is not zero.
    memory({ pid: 4241, ppid: 4240, startTime: 918_310, name: 'sh', rssKb: null, pssKb: null }),
  ]

  it('labels resident and PSS separately and names what could not be read', () => {
    const totals = totalsOf(rows)
    expect(totals.processes).toBe(3)
    expect(totals.rssBytes).toBe(180_000 * 1024)
    expect(totals.pssBytes).toBe(110_000 * 1024)
    expect(totals.rssUnknown).toStrictEqual([4241])
    expect(totals.pssUnknown).toStrictEqual([4241])
    expect(totals.complete).toBe(false)
  })

  it('reports a complete sample only when every field was readable', () => {
    const totals = totalsOf(rows.slice(0, 2))
    expect(totals.complete).toBe(true)
    expect(totals.rssUnknown).toStrictEqual([])
    expect(totals.pssUnknown).toStrictEqual([])
  })
})

describe('report', () => {
  const totals = totalsOf([
    memory({ pid: 4231, ppid: 1, startTime: 918_273, name: 'notre serve', rssKb: 120_000, pssKb: 80_000 }),
    memory({ pid: 4240, ppid: 4231, startTime: 918_300, name: 'node', rssKb: null, pssKb: null }),
  ])

  it('names every phase, its processes and the numbers it could not read', () => {
    const text = renderReport({
      host: 'cachyos-x8664-alex',
      kernel: '6.18.65-1-cachyos-lts',
      root: { pid: 4231, startTime: 918_273 },
      phases: [
        { label: 'ready', totals, pids: [4231, 4240] },
        { label: 'after-turn', totals, pids: [4231, 4240] },
        { label: 'after-teardown', totals: totalsOf([]), pids: [] },
      ],
    })
    expect(text).toContain('cachyos-x8664-alex')
    expect(text).toContain('ready')
    expect(text).toContain('after-teardown')
    expect(text).toContain('PSS')
    // An unknown is reported as unknown, and says which pid hid it.
    expect(text).toContain('4240')
    expect(text).toMatch(/unknown/iu)
    expect(text).toMatch(/resident/iu)
  })
})
