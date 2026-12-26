import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { ShardPlan } from '../shard-plan.ts'

/**
 * main-check's whole-project record run, 2026-12-22: cachyos was landing and m1 is reserve, so emi alone got 2837 files
 * on 1 worker against SHARD_TIMEOUT 1500 s, timed out and was retried on itself with the same list. The plan must
 * say before the start that it cannot fit, and a timeout must never be retried on the host that timed out.
 */
const tree = '/w'
const listText = JSON.stringify(['a', 'b', 'c', 'd'].map(name => ({ file: `${tree}/${name}.test.ts` })))
const durationsText = JSON.stringify({
  projects: {
    unit: {
      files: { 'a.test.ts': { duration: 600_000 }, 'b.test.ts': { duration: 600_000 }, 'c.test.ts': { duration: 400_000 }, 'd.test.ts': { duration: 400_000 } },
    },
  },
})
const plan = (hostsText: string, hostDurationsText = '') =>
  Option.getOrThrow(ShardPlan.planStatic({ listText, durationsText, hostDurationsText, hostsText, tree, only: '', picked: undefined, bound: new Set() }))
/** `count` files both hosts ran, slow `ratio` times slower than fast, and `extra` only fast ran. */
const seen = (input: { readonly count: number; readonly ratio: number; readonly extra: Record<string, number> }) => {
  const both = Array.from({ length: input.count }, (_, at) => [`both-${String(at)}.test.ts`, 1000] as const)
  const files = (entries: ReadonlyArray<readonly [string, number]>) => Object.fromEntries(entries.map(([file, duration]) => [file, { duration }]))

  return JSON.stringify({
    version: 1,
    projects: { fast: { files: files([...both, ...Object.entries(input.extra)]) }, slow: { files: files(both.map(([file, ms]) => [file, ms * input.ratio])) } },
  })
}

describe('the split of a record run', () => {
  const extra = { 'a.test.ts': 600_000, 'b.test.ts': 600_000, 'c.test.ts': 400_000, 'd.test.ts': 400_000 }

  it('prices a file by the time it took on that host, and elsewhere by what the two hosts measured, not by the table', () => {
    // The table calls both hosts equal; the files both ran say slow takes three times as long.
    const { hosts } = plan('fast 1 1.0\nslow 1 1.0\n', seen({ count: 20, ratio: 3, extra }))
    assert.deepStrictEqual(
      hosts.map(({ name, files, seconds }) => ({ name, files, seconds })),
      [
        { name: 'fast', files: ['a.test.ts', 'b.test.ts', 'd.test.ts'], seconds: 1600 },
        { name: 'slow', files: ['c.test.ts'], seconds: 1200 },
      ],
    )
  })

  it('keeps the table while too few files ran on both hosts', () => {
    const { hosts } = plan('fast 1 1.0\nslow 1 1.0\n', seen({ count: 19, ratio: 3, extra }))
    assert.deepStrictEqual(
      hosts.map(({ seconds }) => seconds),
      [1000, 1000],
    )
  })

  it('starts the longest files first', () => {
    assert.deepStrictEqual(plan('emi 1 1.0\n').hosts[0]?.files, ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'])
  })
})

describe('shard plan fit', () => {
  it('names the host whose recorded seconds at its workers and speed overrun the timeout', () => {
    assert.deepStrictEqual(ShardPlan.unfit({ plan: plan('emi 1 1.0\n'), timeoutSeconds: 1500 }), [{ name: 'emi', seconds: 2000 }])
  })

  it('fits when the same list spreads over enough workers or speed', () => {
    assert.deepStrictEqual(ShardPlan.unfit({ plan: plan('emi 2 1.0\n'), timeoutSeconds: 1500 }), [])
    assert.deepStrictEqual(ShardPlan.unfit({ plan: plan('m1 1 4.8\n'), timeoutSeconds: 1500 }), [])
  })

  it('has no host to fit when no host answered', () => {
    assert.deepStrictEqual(plan('').hosts, [])
  })
})

describe('shard reserve steps', () => {
  const m1 = { name: 'm1', maxWorkers: 4, landing: true, spare: true }
  const cachyos = { name: 'cachyos', maxWorkers: 3, landing: true, spare: false }

  it('a landing host joins at 2 workers, then at its most, and the reserve joins last beside it', () => {
    assert.deepStrictEqual(ShardPlan.reserveSteps({ reserve: [m1, cachyos] }), [
      [{ name: 'cachyos', workers: 2, landing: true }],
      [{ name: 'cachyos', workers: 3, landing: true }],
      [
        { name: 'cachyos', workers: 3, landing: true },
        { name: 'm1', workers: 2, landing: true },
      ],
      [
        { name: 'cachyos', workers: 3, landing: true },
        { name: 'm1', workers: 4, landing: true },
      ],
    ])
  })

  it('a one-worker host has one step, and a host with none has no step', () => {
    const one = { name: 'one', maxWorkers: 1, landing: false, spare: true }
    assert.deepStrictEqual(ShardPlan.reserveSteps({ reserve: [{ ...m1, maxWorkers: 0 }, one] }), [[{ name: 'one', workers: 1, landing: false }]])
  })
})

describe('the queue of a gate', () => {
  const host = (name: string, over: { readonly workers?: number; readonly freeIn?: number; readonly roundCost?: number; readonly load?: number } = {}) => ({
    name,
    workers: 1,
    freeIn: 0,
    roundCost: 0,
    load: 1,
    ...over,
  })
  const priced = (file: string, fast: number, slow: number, home?: string) => ({
    file,
    on: new Map([
      ['fast', fast * 1000],
      ['slow', slow * 1000],
    ]),
    home,
  })
  /** One round: a claim is the host's whole share. */
  const all = 1

  it('a slow host is not given a file that ends after the fast one could have run it', () => {
    const files = [priced('long', 40, 100), priced('short', 10, 30)]
    const hosts = [host('fast'), host('slow')]
    assert.deepStrictEqual(ShardPlan.claim({ files, hosts, host: 'slow', rounds: all }).files, ['short'])
    assert.deepStrictEqual(ShardPlan.claim({ files, hosts, host: 'fast', rounds: all }).files, ['long'])
    // The fast host runs something else for longer than the slow one takes: now the slow one ends it sooner.
    const busy = [host('fast', { freeIn: 80_000 }), host('slow')]
    assert.deepStrictEqual(ShardPlan.claim({ files, hosts: busy, host: 'slow', rounds: all }), { files: ['long'], ms: 100_000 })
  })

  it('a host takes nothing when a round there costs more than the others need', () => {
    const files = [priced('a', 4, 4), priced('b', 4, 4)]
    assert.deepStrictEqual(ShardPlan.claim({ files, hosts: [host('fast'), host('slow', { roundCost: 12_000 })], host: 'slow', rounds: 2 }).files, [])
  })

  it('a claim fills every worker and leaves the later part of a long share for another plan', () => {
    const files = Array.from({ length: 12 }, (_, at) => priced(`f${String(at).padStart(2, '0')}`, 20, 2000))
    const hosts = [host('fast', { workers: 2 }), host('slow')]
    const first = ShardPlan.claim({ files, hosts, host: 'fast', rounds: 2 })
    assert.deepStrictEqual(first, { files: ['f00', 'f01', 'f02', 'f03', 'f04', 'f05'], ms: 60_000 })
    const short = ShardPlan.claim({ files: files.slice(0, 3), hosts: [host('fast', { workers: 4 }), host('slow')], host: 'fast', rounds: 2 })
    assert.deepStrictEqual(short.files, ['f00', 'f01', 'f02'])
  })

  it('a likely-red file is in the first claim however short it is, and every file still runs once', () => {
    const files = [...Array.from({ length: 12 }, (_, at) => priced(`f${String(at).padStart(2, '0')}`, 20, 2000)), priced('short', 1, 100)]
    const hosts = [host('fast', { workers: 2 }), host('slow')]
    const claimOf = (from: typeof files) => ShardPlan.claim({ files: from, hosts, host: 'fast', rounds: 2 }).files
    assert.notInclude(claimOf(files), 'short')
    const led = files.map(entry => ({ ...entry, first: entry.file === 'short' }))
    const claimed = claimOf(led)
    assert.strictEqual(claimed[0], 'short')
    const after = claimOf(led.filter(({ file }) => !claimed.includes(file)))
    assert.strictEqual(new Set([...claimed, ...after]).size, claimed.length + after.length)
  })

  it('the last host takes everything left in one run, unless that run could reach the limit of a batch', () => {
    const files = Array.from({ length: 30 }, (_, at) => priced(`f${String(at).padStart(2, '0')}`, 20, 20))
    const alone = (over: Parameters<typeof host>[1]) => ShardPlan.claim({ files, hosts: [host('fast', over)], host: 'fast', rounds: 2 })
    assert.deepStrictEqual(alone({ workers: 2 }), { files: files.map(({ file }) => file), ms: 300_000 })
    // One worker would need 600 s: half of it, then the rest is short enough for one run.
    assert.strictEqual(alone({ workers: 1 }).files.length, 15)
    // The same files on a host twice as slow as its record says.
    assert.strictEqual(alone({ workers: 2, load: 2 }).files.length, 16)
  })

  it('the first files are claimed before longer ones, and a host they do not need takes the others', () => {
    const files = [priced('long', 90, 90), priced('direct', 20, 200)]
    const hosts = [host('fast'), host('slow')]
    const claimed = (name: string, over: { readonly hosts?: typeof hosts; readonly ordered?: boolean } = {}) =>
      ShardPlan.claimFirst({ files, hosts: over.hosts ?? hosts, host: name, rounds: 1, first: new Set(['direct']), ordered: over.ordered ?? false }).files
    assert.deepStrictEqual(claimed('fast'), ['direct'])
    assert.deepStrictEqual(claimed('slow', { hosts: [host('fast', { freeIn: 5_000 }), host('slow')] }), ['long'])
    assert.deepStrictEqual(claimed('fast', { hosts: [host('fast')], ordered: true }).toSorted(), ['direct', 'long'])
  })

  it('a likely-red file leads the direct ones, however short, and both are claimed before the others', () => {
    const files = [
      priced('long', 90, 9000),
      ...Array.from({ length: 12 }, (_, at) => priced(`direct${String(at).padStart(2, '0')}`, 20, 2000)),
      { ...priced('red', 1, 100), first: true },
    ]
    const claimed = ShardPlan.claimFirst({
      files,
      hosts: [host('fast', { workers: 2 }), host('slow')],
      host: 'fast',
      rounds: 2,
      first: new Set(files.map(({ file }) => file).filter(file => file !== 'long')),
      ordered: true,
    }).files
    assert.strictEqual(claimed[0], 'red')
    assert.notInclude(claimed, 'long')
    assert.isAbove(claimed.length, 1)
  })

  it('claims in any order run every file once, also after a host dropped', () => {
    const everything = Array.from({ length: 30 }, (_, at) => priced(`f${String(at)}`, 1 + (at % 7) * 9, 2 + (at % 5) * 17, at === 3 ? 'slow' : undefined))
    const left = new Map(everything.map(entry => [entry.file, entry]))
    const ran: Array<string> = []
    let hosts = [host('fast', { workers: 3 }), host('slow', { workers: 2 })]
    for (let turn = 0; left.size > 0 && turn < 100; turn++) {
      if (turn === 4) hosts = hosts.filter(({ name }) => name === 'fast')
      const { files } = ShardPlan.claim({ files: [...left.values()], hosts, host: turn % 2 === 0 ? 'slow' : 'fast', rounds: 2 })
      for (const file of files) left.delete(file)
      ran.push(...files)
    }
    assert.deepStrictEqual(ran.toSorted(), everything.map(({ file }) => file).toSorted())
  })

  it('a batch is taken back once it is late by what running it again costs on the free host', () => {
    const files = [priced('a', 20, 40), priced('b', 10, 40)]
    const free = host('fast', { workers: 2, roundCost: 1500 })
    assert.isFalse(ShardPlan.late({ files, host: free, overdueMs: -5000 }))
    assert.isFalse(ShardPlan.late({ files, host: free, overdueMs: 21_499 }))
    assert.isTrue(ShardPlan.late({ files, host: free, overdueMs: 21_500 }))
    // A busier host needs longer for them, so it waits longer.
    assert.isFalse(ShardPlan.late({ files, host: { ...free, load: 2 }, overdueMs: 21_500 }))
  })

  it('a host whose files take longer than recorded gets less of the next round', () => {
    assert.strictEqual(ShardPlan.measuredLoad({ load: 1, expectedMs: 20_000, tookMs: 50_000, stored: false }), 2.5)
    assert.strictEqual(ShardPlan.measuredLoad({ load: 1, expectedMs: 1000, tookMs: 9000, stored: false }), 1)
    assert.strictEqual(ShardPlan.measuredLoad({ load: 2, expectedMs: 10_000, tookMs: 90_000, stored: false }), 4)
    assert.strictEqual(ShardPlan.measuredLoad({ load: 1, expectedMs: 20_000, tookMs: 1000, stored: false }), 0.5)
    // Served from the store: a short batch says nothing about the host, a long one still does.
    assert.strictEqual(ShardPlan.measuredLoad({ load: 1, expectedMs: 20_000, tookMs: 1000, stored: true }), 1)
    assert.strictEqual(ShardPlan.measuredLoad({ load: 1, expectedMs: 20_000, tookMs: 50_000, stored: true }), 2.5)
    const files = Array.from({ length: 8 }, (_, at) => priced(`f${String(at)}`, 10, 10))
    const share = (load: number) => ShardPlan.claim({ files, hosts: [host('fast', { load }), host('slow')], host: 'fast', rounds: all }).files.length
    assert.deepStrictEqual([share(1), share(4)], [4, 1])
  })

  it('a file with host-bound tests has the host that runs them for home, and any host once that one is gone', () => {
    const files = (a: number, b: number) => ({ 'a.test.ts': { duration: a }, 'b.test.ts': { duration: b } })
    const queue = Option.getOrThrow(
      ShardPlan.planQueue({
        listText,
        durationsText,
        hostDurationsText: JSON.stringify({ projects: { fast: { files: files(2000, 2000) }, slow: { files: files(30_000, 100) } } }),
        hostsText: 'fast 1 1.0\nslow 1 1.0\n',
        tree,
        only: '',
        picked: ['a.test.ts', 'b.test.ts', 'c.test.ts'],
        bound: new Set(['a.test.ts', 'b.test.ts']),
        first: new Set(['c.test.ts']),
      }),
    )
    assert.deepStrictEqual(
      queue.files.map(({ file, home }) => [file, home]),
      [
        ['a.test.ts', 'slow'],
        ['b.test.ts', 'fast'],
        ['c.test.ts', undefined],
      ],
    )
    assert.deepStrictEqual(
      queue.files.map(({ first }) => first),
      [false, false, true],
    )
    // Priced by its own recorded time on each host, whatever the hosts' speeds say.
    assert.deepStrictEqual(
      [...(queue.files[0]?.on ?? [])],
      [
        ['fast', 2000],
        ['slow', 30_000],
      ],
    )
    const bound = [priced('bound', 1, 30, 'slow')]
    assert.deepStrictEqual(ShardPlan.claim({ files: bound, hosts: [host('fast'), host('slow')], host: 'fast', rounds: 2 }).files, [])
    assert.deepStrictEqual(ShardPlan.claim({ files: bound, hosts: [host('fast')], host: 'fast', rounds: 2 }).files, ['bound'])
  })
})

describe('the split of a record run and host-bound tests', () => {
  it('sends a file whose cases skip on a host to the one that runs them, and to the host there is when that one is away', () => {
    // 2026-12-23, main's run of 17effd52: shard-unit.test.ts ran on macOS only and disk.test.ts on Linux only, each where its cases skip.
    const files = (a: number, b: number) => ({ 'a.test.ts': { duration: a }, 'b.test.ts': { duration: b } })
    const split = (hostsText: string, bound: ReadonlyArray<string>) =>
      Option.getOrThrow(
        ShardPlan.planStatic({
          listText,
          durationsText,
          hostDurationsText: JSON.stringify({ projects: { fast: { files: files(2000, 5000) }, slow: { files: files(30_000, 100) } } }),
          hostsText,
          tree,
          only: '',
          picked: ['a.test.ts', 'b.test.ts'],
          bound: new Set(bound),
        }),
      ).hosts.map(({ name, files }) => [name, files])
    const both = 'fast 1 1.0\nslow 1 1.0\n'
    const all = ['a.test.ts', 'b.test.ts']
    assert.deepStrictEqual(split(both, []), [
      ['fast', ['a.test.ts']],
      ['slow', ['b.test.ts']],
    ])
    assert.deepStrictEqual(split(both, all), [
      ['fast', ['b.test.ts']],
      ['slow', ['a.test.ts']],
    ])
    assert.deepStrictEqual(split('fast 1 1.0\n', all), [['fast', ['b.test.ts', 'a.test.ts']]])
  })
})

describe('shard retry host', () => {
  it('never retries a timeout on the host that timed out', () => {
    assert.isTrue(Option.isNone(ShardPlan.retryHost({ host: 'emi', firstRc: '124', complete: [] })))
  })

  it('moves a timeout to a host that completed its own list', () => {
    assert.deepStrictEqual(ShardPlan.retryHost({ host: 'emi', firstRc: '124', complete: ['cachyos'] }), Option.some('cachyos'))
  })

  it('retries any other failure on the same host when no other completed', () => {
    assert.deepStrictEqual(ShardPlan.retryHost({ host: 'emi', firstRc: '75', complete: [] }), Option.some('emi'))
  })

  it('names the program a host lacks, also beside a line of many million characters', () => {
    const picture = 'A'.repeat(12 * 1024 * 1024)
    assert.strictEqual(ShardPlan.lacks(`${picture}\nbash: line 1: node: command not found\n`), 'node: command not found')
    assert.isUndefined(ShardPlan.lacks(picture))
  })
})
