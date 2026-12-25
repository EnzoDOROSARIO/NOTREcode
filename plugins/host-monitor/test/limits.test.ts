import { assert, describe, it } from '@effect/vitest'
import type { HostProcess } from '../src/contracts.ts'
import { surplusOf } from '../src/limits.ts'

const row = (pid: number, command: string, owner: HostProcess['owner'], killable = owner !== null): HostProcess => ({
  pid,
  ppid: 1,
  name: command.split(' ')[0] ?? command,
  command,
  cpuPercent: 1,
  memoryBytes: 1024,
  cpuTimeMs: 10,
  owner,
  killable,
})

const owner = { kind: 'child' as const, label: 'tsrs', thread: null }

describe('surplus processes over a spawn limit', () => {
  it('counts only attributed processes, keeps the oldest pid and marks the newer ones as surplus', () => {
    const statuses = surplusOf({
      rows: [
        row(30, '/opt/bin/tsrs --lsp', owner),
        row(10, '/opt/bin/tsrs --lsp', { kind: 'test', label: 'tsrs', thread: 't1' }),
        row(20, '/opt/bin/tsrs --lsp', null),
        row(40, '/bin/echo tsrs', owner),
      ],
      agents: new Set(),
      limits: [{ command: 'tsrs', max: 1, mode: 'refuse', waitMs: 60_000 }],
    })
    assert.deepStrictEqual(
      statuses.map(status => [status.command, status.max, status.running]),
      [['tsrs', 1, 2]],
    )
    assert.deepStrictEqual(
      statuses[0]?.surplus.map(entry => entry.pid),
      [30],
    )
  })

  it('reports an empty surplus when every matching process fits, and one status per configured limit', () => {
    const statuses = surplusOf({
      rows: [row(10, 'pnpm install --frozen-lockfile', owner)],
      agents: new Set(),
      limits: [
        { command: 'tsrs', max: 1, mode: 'refuse', waitMs: 60_000 },
        { command: 'pnpm install', max: 1, mode: 'queue', waitMs: 5_000 },
      ],
    })
    assert.deepStrictEqual(
      statuses.map(status => [status.command, status.running, status.surplus.length]),
      [
        ['tsrs', 0, 0],
        ['pnpm install', 1, 0],
      ],
    )
  })

  it('counts an agent against its limit and leaves it alone, while a surplus tool it started is still surplus', () => {
    const agent = { kind: 'harness' as const, label: 'claude', thread: 't1' }
    const [claude, tsrs] = surplusOf({
      rows: [row(10, 'claude --print', agent), row(20, 'claude --print', agent), row(30, 'tsrs --lsp', agent), row(40, 'tsrs --lsp', agent)],
      agents: new Set([10, 20]),
      limits: [
        { command: 'claude', max: 1, mode: 'refuse', waitMs: 60_000 },
        { command: 'tsrs', max: 1, mode: 'refuse', waitMs: 60_000 },
      ],
    })
    assert.deepStrictEqual([claude?.running, claude?.surplus.map(entry => entry.pid), claude?.leftAlone.map(entry => entry.pid)], [2, [], [20]])
    assert.deepStrictEqual([tsrs?.running, tsrs?.surplus.map(entry => entry.pid), tsrs?.leftAlone.map(entry => entry.pid)], [2, [40], []])
  })
})
