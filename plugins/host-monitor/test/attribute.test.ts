import { assert, describe, it } from '@effect/vitest'
import { HostOwners } from '../src/attribute.ts'
import type { PsRow } from '../src/parse.ts'

const row = (pid: number, ppid: number, command: string): PsRow => ({ pid, ppid, cpuPercent: 0, memoryBytes: 0, cpuTimeMs: 0, command })

/**
 * A machine: launchd, the owner's shell and editor, the NOTREcode server (812) with a claude turn and a vitest run under
 * it, the processes supervisor (700) with one supervised dev server (701) and its child, and a fleet worker.
 */
const machine: ReadonlyArray<PsRow> = [
  row(1, 0, '/sbin/launchd'),
  row(500, 1, '/bin/zsh -l'),
  row(501, 500, '/Applications/Zed.app/Contents/MacOS/zed'),
  row(812, 500, 'notre serve :7340'),
  row(900, 812, '/Users/me/.local/bin/claude --print --output-format stream-json'),
  row(901, 900, '/bin/zsh -c pnpm test'),
  row(950, 812, 'node /repo/node_modules/vitest/vitest.mjs run plugins/x'),
  row(951, 950, 'node /repo/node_modules/tinypool/dist/process.js'),
  row(960, 812, 'notre plugin codemode'),
  row(700, 1, 'notre supervisor .notrecode'),
  row(701, 700, '/bin/sh -c pnpm run dev'),
  row(702, 701, 'node vite --port 5173'),
  row(800, 1, 'notre worker emi-1'),
  row(801, 800, '/usr/bin/codex exec'),
  row(600, 500, '/Users/me/.local/bin/claude'),
  row(610, 500, 'node /other/repo/node_modules/vitest/vitest.mjs run'),
]

describe('attributeOwners', () => {
  const owners = HostOwners.attribute({
    rows: machine,
    selfPid: 812,
    supervised: [{ pid: 701, name: 'dev', thread: 'thread-a' }],
    probes: new Set(),
    harnesses: [],
  })

  it('names the server itself and leaves the owner’s own processes unowned', () => {
    assert.deepStrictEqual(owners.get(812), { kind: 'server', label: 'NOTREcode server', thread: null })
    assert.strictEqual(owners.get(500), undefined)
    assert.strictEqual(owners.get(501), undefined)
    assert.strictEqual(owners.get(1), undefined)
  })

  it('names harness CLIs and test runs under the server, and their children with them', () => {
    assert.deepStrictEqual(owners.get(900), { kind: 'harness', label: 'claude', thread: null })
    assert.deepStrictEqual(owners.get(901), { kind: 'harness', label: 'claude', thread: null })
    assert.deepStrictEqual(owners.get(950), { kind: 'test', label: 'vitest', thread: null })
    assert.deepStrictEqual(owners.get(951), { kind: 'test', label: 'vitest', thread: null })
    assert.deepStrictEqual(owners.get(960), { kind: 'child', label: 'notre plugin codemode', thread: null })
  })

  it('names the thread of a harness CLI its runtime recorded, down its tree', () => {
    const recorded = HostOwners.attribute({
      rows: machine,
      selfPid: 812,
      supervised: [],
      probes: new Set(),
      harnesses: [
        { pid: 900, agent: 'claude-code', thread: 'thread-b' },
        { pid: 600, agent: 'claude-code', thread: 'thread-c' },
      ],
    })
    assert.deepStrictEqual(recorded.get(900), { kind: 'harness', label: 'claude-code', thread: 'thread-b' })
    assert.deepStrictEqual(recorded.get(901), { kind: 'harness', label: 'claude-code', thread: 'thread-b' })
    assert.deepStrictEqual(recorded.get(600), { kind: 'harness', label: 'claude-code', thread: 'thread-c' })
  })

  it('names the supervisor and each supervised process with the thread that started it, down its tree', () => {
    assert.deepStrictEqual(owners.get(700), { kind: 'supervisor', label: 'notre supervisor .notrecode', thread: null })
    assert.deepStrictEqual(owners.get(701), { kind: 'supervised', label: 'dev', thread: 'thread-a' })
    assert.deepStrictEqual(owners.get(702), { kind: 'supervised', label: 'dev', thread: 'thread-a' })
  })

  it('names a fleet worker, with what it runs under it', () => {
    assert.deepStrictEqual(owners.get(800), { kind: 'worker', label: 'notre worker emi-1', thread: null })
    assert.deepStrictEqual(owners.get(801), { kind: 'worker', label: 'notre worker emi-1', thread: null })
  })

  it('leaves a harness CLI or a test run the person started themselves unowned', () => {
    assert.strictEqual(owners.get(600), undefined)
    assert.strictEqual(owners.get(610), undefined)
  })

  it('offers End only for what this server or its supervisor started', () => {
    const endable = [...owners].filter(([, owner]) => HostOwners.killable(owner)).map(([pid]) => pid)
    assert.deepStrictEqual(
      endable.toSorted((left, right) => left - right),
      [701, 702, 900, 901, 950, 951, 960],
    )
  })

  it('names a terminal as the Processes panel does, with the thread its name carries', () => {
    const rows = [...machine, row(710, 700, '/bin/zsh -l')]
    const named = HostOwners.attribute({
      rows,
      selfPid: 812,
      supervised: [{ pid: 710, name: 'terminal:0c8cd44f-c9f8:p247', thread: null }],
      probes: new Set(),
      harnesses: [],
    })
    assert.deepStrictEqual(named.get(710), { kind: 'supervised', label: 'Terminal p247', thread: '0c8cd44f-c9f8' })
  })

  it('counts the probes the sampler runs as the server itself, not as a server child', () => {
    const rows = [...machine, row(970, 812, 'ps -Aww -o pid=,ppid=,pcpu=,rss=,time=,stat=,args='), row(971, 812, 'df -P -k /Users/me')]
    const sampled = HostOwners.attribute({ rows, selfPid: 812, supervised: [], probes: new Set([970, 971]), harnesses: [] })
    assert.deepStrictEqual(sampled.get(970), { kind: 'server', label: 'NOTREcode server', thread: null })
    assert.deepStrictEqual(sampled.get(971), { kind: 'server', label: 'NOTREcode server', thread: null })
    assert.isFalse(HostOwners.killable(sampled.get(970)))
  })

  it('survives a parent cycle a racing ps can print', () => {
    const cyclic = HostOwners.attribute({ rows: [row(10, 11, 'a'), row(11, 10, 'b')], selfPid: 999, supervised: [], probes: new Set(), harnesses: [] })
    assert.strictEqual(cyclic.size, 0)
  })
})

describe('threadUsage', () => {
  it('sums what each thread started, its harness CLIs and their children included, heaviest first (Chrome’s task manager per tab)', () => {
    const rows = [
      ...machine,
      row(703, 700, '/bin/sh -c pnpm test --watch'),
      row(704, 703, '/Users/me/.local/bin/codex exec'),
      row(705, 704, 'node /repo/node_modules/vitest/vitest.mjs'),
    ].map(each => ({ ...each, cpuPercent: each.pid >= 703 ? 20 : 1, memoryBytes: 100 }))
    const owners = HostOwners.attribute({
      rows,
      selfPid: 812,
      supervised: [
        { pid: 701, name: 'dev', thread: 'thread-a' },
        { pid: 703, name: 'tests', thread: 'thread-b' },
      ],
      probes: new Set(),
      harnesses: [],
    })
    assert.deepStrictEqual(owners.get(704), { kind: 'harness', label: 'codex', thread: 'thread-b' }, 'a CLI a thread’s process started is that thread’s')
    assert.deepStrictEqual(HostOwners.threads({ rows, owners }), [
      { thread: 'thread-b', processes: 3, cpuPercent: 60, memoryBytes: 300 },
      { thread: 'thread-a', processes: 2, cpuPercent: 2, memoryBytes: 200 },
    ])
  })
})

describe('ownerUsage', () => {
  it('sums each owner once and folds every other installation’s notre process into one row', () => {
    const rows = [...machine, row(1000, 500, 'notre serve :7341'), row(1001, 1000, '/Users/me/.local/bin/claude'), row(1100, 1, 'notre tui')].map(each => ({
      ...each,
      cpuPercent: 1,
      memoryBytes: 10,
    }))
    const usage = HostOwners.usage({ rows, owners: HostOwners.attribute({ rows, selfPid: 812, supervised: [], probes: new Set(), harnesses: [] }) })
    const others = usage.filter(entry => entry.owner.kind === 'notre')
    assert.deepStrictEqual(others, [
      { owner: { kind: 'notre', label: 'Other notrecode installations', thread: null }, processes: 3, cpuPercent: 3, memoryBytes: 30 },
    ])
    assert.deepStrictEqual(
      usage.find(entry => entry.owner.kind === 'server'),
      { owner: { kind: 'server', label: 'NOTREcode server', thread: null }, processes: 1, cpuPercent: 1, memoryBytes: 10 },
    )
  })
})
