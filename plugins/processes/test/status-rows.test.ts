import { assert, describe, it } from '@effect/vitest'
import { type Process } from '../src/contracts.ts'
import { processRows } from '../src/status-rows.ts'

const record = (name: string, fields: Partial<Process> = {}): Process => ({
  name,
  command: 'true',
  cwd: '/work',
  thread: 'thread-one',
  env: {},
  ports: {},
  restart: { policy: 'never', maxRestarts: 0 },
  status: 'running',
  pid: 100,
  exitCode: null,
  restarts: 0,
  startedAt: 1_000,
  updatedAt: 1_000,
  log: '/work/out.log',
  note: null,
  terminal: false,
  ...fields,
})

describe('the processes status rows', () => {
  it('groups rows by the thread that started them, the newest thread first and the unowned last', () => {
    const groups = processRows({
      processes: [
        record('old-worker', { thread: 'thread-one', command: 'node one.js', startedAt: 1_000 }),
        record('new-worker', { thread: 'thread-two', command: 'node two.js', startedAt: 2_000 }),
        record('loose-worker', { thread: null, command: 'node loose.js', startedAt: 3_000 }),
      ],
      titles: new Map([
        ['thread-one', '  Old thread  '],
        ['thread-two', 'New thread'],
      ]),
    }).groups

    assert.deepStrictEqual(
      groups.map(group => ({ id: group.id, title: group.title, folded: group.folded, command: group.command })),
      [
        {
          id: 'thread-two',
          title: 'New thread',
          folded: false,
          command: { command: 'page.thread.open', input: { threadId: 'thread-two', title: 'New thread' } },
        },
        {
          id: 'thread-one',
          title: 'Old thread',
          folded: false,
          command: { command: 'page.thread.open', input: { threadId: 'thread-one', title: 'Old thread' } },
        },
        { id: 'none', title: 'Not in a thread', folded: false, command: undefined },
      ],
    )
  })

  it('names terminals per thread, numbering the oldest first, and only a lone terminal bears no number', () => {
    const paired =
      processRows({
        processes: [
          record('dev', { thread: 'thread-one', command: 'pnpm run dev', startedAt: 5_000 }),
          record('terminal:thread-one:b', { thread: 'thread-one', terminal: true, command: '/bin/zsh -l', startedAt: 2_000 }),
          record('terminal:thread-one:a', { thread: 'thread-one', terminal: true, command: '/bin/zsh -l', startedAt: 1_000 }),
        ],
        titles: new Map([['thread-one', 'One']]),
      }).groups[0]?.rows ?? []

    assert.deepStrictEqual(
      paired.map(row => ({ id: row.id, title: row.title, detail: row.detail })),
      [
        { id: 'dev', title: 'dev', detail: 'pnpm run dev' },
        { id: 'terminal:thread-one:b', title: 'Terminal 2', detail: 'zsh' },
        { id: 'terminal:thread-one:a', title: 'Terminal 1', detail: 'zsh' },
      ],
    )

    const lone =
      processRows({
        processes: [record('terminal:thread-one:a', { thread: 'thread-one', terminal: true, command: '/bin/zsh -l' })],
        titles: new Map([['thread-one', 'One']]),
      }).groups[0]?.rows ?? []

    assert.deepStrictEqual(
      lone.map(row => ({ title: row.title, detail: row.detail })),
      [{ title: 'Terminal', detail: 'zsh' }],
    )
  })

  it('names the addresses and the command of a plain process', () => {
    const [web] =
      processRows({
        processes: [record('web', { thread: 'thread-one', command: 'pnpm run dev', ports: { http: 5173 }, startedAt: 1_000 })],
        titles: new Map([['thread-one', 'One']]),
      }).groups[0]?.rows ?? []

    assert.deepStrictEqual(web, {
      id: 'web',
      title: 'web',
      detail: 'localhost:5173 · pnpm run dev',
      at: null,
      since: 1_000,
      state: 'running',
      model: '',
      account: '',
      depth: 0,
      parent: '',
      act: { name: 'web' },
      command: { command: 'page.panel.open', input: { kind: 'processes', params: { process: 'web' } } },
    })

    const [api] =
      processRows({
        processes: [record('api', { thread: 'thread-one', command: 'pnpm run dev', ports: { ws: 5174, http: 5173 } })],
        titles: new Map([['thread-one', 'One']]),
      }).groups[0]?.rows ?? []
    assert.strictEqual(api?.detail, 'localhost:5173, 5174 · pnpm run dev')

    const [remote] =
      processRows({
        processes: [record('remote', { thread: 'thread-one', worker: 'machine-two', command: 'node server.js', ports: { http: 4100 } })],
        titles: new Map([['thread-one', 'One']]),
      }).groups[0]?.rows ?? []
    assert.strictEqual(remote?.detail, 'machine-two:4100 · node server.js')

    const [bare] =
      processRows({
        processes: [record('bare', { thread: null, worker: 'machine-two', command: 'node worker.js' })],
        titles: new Map(),
      }).groups[0]?.rows ?? []
    assert.strictEqual(bare?.detail, 'machine-two · node worker.js')
  })

  it('shows the command as the title when the name holds an id', () => {
    const [uuidRow] =
      processRows({
        processes: [
          record('a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', {
            thread: null,
            command: 'pnpm test',
            ports: { http: 3000 },
            startedAt: 1_000,
          }),
        ],
        titles: new Map(),
      }).groups[0]?.rows ?? []
    assert.deepStrictEqual({ title: uuidRow?.title, detail: uuidRow?.detail }, { title: 'pnpm test', detail: 'localhost:3000' })

    const [hexRow] =
      processRows({
        processes: [record('deadbeefcafe', { thread: null, command: 'make build', startedAt: 2_000 })],
        titles: new Map(),
      }).groups[0]?.rows ?? []
    assert.deepStrictEqual({ title: hexRow?.title, detail: hexRow?.detail }, { title: 'make build', detail: '' })
  })

  it('never puts a thread id, a pid, a cwd, a log path or the environment in a title or a detail', () => {
    const rows = processRows({
      processes: [
        record('api', {
          thread: 'thread-secret',
          command: 'node server.js',
          cwd: '/work/thread-secret',
          log: '/logs/thread-secret.log',
          pid: 987_654,
          env: { TOKEN: 'thread-secret-token' },
          ports: { http: 4200 },
        }),
      ],
      titles: new Map([['thread-secret', 'Secret thread']]),
    }).groups.flatMap(group => group.rows)
    const text = rows.map(row => `${row.title}\n${row.detail}`).join('\n')

    assert.notInclude(text, 'thread-secret')
    assert.notInclude(text, '987654')
    assert.notInclude(text, '/work')
    assert.notInclude(text, '/logs')
    assert.notInclude(text, 'TOKEN')
    assert.notInclude(text, 'thread-secret-token')
  })

  it('leaves a stopped process out', () => {
    const groups = processRows({
      processes: [
        record('gone', { thread: 'thread-one', status: 'exited', startedAt: 1_000 }),
        record('failed', { thread: null, status: 'failed', startedAt: 2_000 }),
      ],
      titles: new Map([['thread-one', 'One']]),
    }).groups

    assert.deepStrictEqual(groups, [])
  })
})
