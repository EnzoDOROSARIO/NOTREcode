import { assert, describe, it } from '@effect/vitest'
import type { Thread } from '../src/contracts.ts'
import type { ThreadFacts } from '../src/facts-contracts.ts'
import { rowCardLines, type RowUsage } from '../src/ui/thread-row-card.ts'

const now = 1_000_000

const thread = (project: string | null = '/home/me/notrecode'): Thread => ({
  id: 'a',
  title: 'Alpha',
  project,
  createdBy: { id: 'web-dev', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const fact = (overrides: Partial<ThreadFacts> = {}): ThreadFacts => ({
  thread: 'a',
  unread: false,
  state: 'idle',
  activity: '',
  notified: 0,
  jobs: 0,
  subagents: 0,
  pinned: false,
  done: false,
  snoozedUntil: null,
  settled: false,
  parent: null,
  empty: false,
  host: '',
  waitingOn: '',
  startedAt: null,
  endedAt: null,
  model: '',
  account: '',
  ...overrides,
})

const usage = (overrides: Partial<RowUsage> = {}): RowUsage => ({
  turns: 2,
  steps: 5,
  tokens: 12_345,
  cacheHit: 81.4,
  costMicros: 420_000,
  ...overrides,
})

const labels = (lines: ReadonlyArray<{ readonly label: string; readonly value: string }>) => Object.fromEntries(lines.map(line => [line.label, line.value]))

describe('the thread row hover card lines', () => {
  it('names the model, account, running turn, usage and project of a local row', () => {
    const lines = rowCardLines({
      thread: thread(),
      facts: fact({
        state: 'working',
        startedAt: now - 5_000,
        model: 'opencode-go/deepseek-v4.1-flash',
        account: 'opencode-go-mathias',
      }),
      machine: '',
      offline: false,
      usage: usage(),
      remote: false,
      now,
    })
    assert.deepStrictEqual(
      lines.map(line => line.label),
      ['Model', 'Account', 'Turn', 'Steps', 'Tokens', 'Cost', 'Project'],
    )
    assert.deepStrictEqual(labels(lines), {
      Model: 'opencode-go/deepseek-v4.1-flash',
      Account: 'opencode-go-mathias',
      Turn: 'Running · 5s',
      Steps: '2 turns · 5 steps',
      Tokens: '12K tok · cache 81%',
      Cost: '≈$0.42',
      Project: 'notrecode',
    })
    assert.strictEqual(lines.find(line => line.label === 'Project')?.tip, '/home/me/notrecode')
  })

  it('names a paired row’s machine and says its usage is read on that machine, with no local steps', () => {
    const lines = rowCardLines({
      thread: thread('/srv/app'),
      facts: fact({ host: 'mini' }),
      machine: 'mini',
      offline: true,
      usage: undefined,
      remote: true,
      now,
    })
    assert.deepStrictEqual(labels(lines), {
      Machine: 'mini · offline',
      Usage: 'on mini',
      Project: 'app',
    })
  })

  it('says reading while the usage read is out, unknown when it failed, and leaves out a zero cost', () => {
    const base = { thread: thread(), facts: fact(), machine: '', offline: false, remote: false, now }
    assert.deepStrictEqual(labels(rowCardLines({ ...base, usage: undefined })), { Usage: 'reading…', Project: 'notrecode' })
    assert.deepStrictEqual(labels(rowCardLines({ ...base, usage: null })), { Usage: 'unknown', Project: 'notrecode' })
    const free = labels(rowCardLines({ ...base, usage: usage({ costMicros: 0 }) }))
    assert.isUndefined(free.Cost)
    assert.strictEqual(free.Tokens, '12K tok · cache 81%')
  })

  it('leaves out a missing model, account and machine', () => {
    const lines = rowCardLines({
      thread: thread(),
      facts: fact({ model: '', account: '' }),
      machine: '',
      offline: false,
      usage: usage(),
      remote: false,
      now,
    })
    assert.deepStrictEqual(
      lines.map(line => line.label),
      ['Steps', 'Tokens', 'Cost', 'Project'],
    )
  })

  it('writes an idle turn with its duration and age, and a failed one with its duration', () => {
    const base = { thread: thread(), machine: '', offline: false, usage: usage(), remote: false, now }
    const done = labels(
      rowCardLines({
        ...base,
        facts: fact({ startedAt: now - 6 * 60_000, endedAt: now - 5 * 60_000 }),
      }),
    )
    assert.strictEqual(done.Turn, 'Done · 1m 00s · 5m ago')
    const failed = labels(
      rowCardLines({
        ...base,
        facts: fact({ state: 'failed', startedAt: now - 3_000, endedAt: now - 1_000 }),
      }),
    )
    assert.strictEqual(failed.Turn, 'Failed · 2s')
  })
})
