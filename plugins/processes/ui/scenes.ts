import { defineScenes } from '@notrecode/ui-scenes/contracts'
import type { Process } from '../src/contracts.ts'
import { processRows } from '../src/status-rows.ts'

/**
 * The Processes panel's scenes (`plugins/processes/src/ui/processes.ts`, owner round 29 item 8): nothing started yet,
 * the read in flight, a read that failed, and a working machine — a dev server with its port, a watcher restarted twice
 * and a terminal running, then the terminals and the lint run that ended, folded under them — each named by the thread
 * that started it (`threads.list`).
 */

/** 2026-12-05T17:00:00Z. */
const at = 1_796_490_000_000
const minute = 60_000

const process = (name: string, over: Partial<Process>): Process => ({
  name,
  command: 'pnpm run dev',
  cwd: '/Users/me/dev/notrecode-threads/thread-410c9f',
  thread: null,
  env: {},
  ports: {},
  restart: { policy: 'never', maxRestarts: 3 },
  status: 'running',
  pid: 48_213,
  exitCode: null,
  restarts: 0,
  startedAt: at - 40 * minute,
  updatedAt: at - 40 * minute,
  log: `/Users/me/.notrecode/processes/${name}.log`,
  note: null,
  terminal: false,
  ...over,
})

const login = '0c8cd44f-c9f8-46d7-a17b-6a8fa95cd830'
const gq56 = 'feacbe19-08f6-406e-b17e-1124f680b466'
const dweb = 'f10d4d36-c38d-4a53-a916-89fc1dea0f62'

/** One row of `threads.list`. */
const thread = (id: string, title: string) => ({
  id,
  title,
  project: '/Users/me/dev/notrecode',
  createdBy: { id: 'local', kind: 'human' as const, installation: null },
  createdAt: at - 400 * minute,
  updatedAt: at,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const threads = [
  thread(login, 'Fix the flaky login test'),
  thread(gq56, 'gq56 health hint width'),
  thread(dweb, 'dogfood d-web: what colour is the focus ring'),
]

const machine: ReadonlyArray<Process> = [
  process('web-dev', { thread: login, command: 'pnpm --filter @notrecode/web run dev --port 5173', ports: { http: 5173 } }),
  process('typecheck-watch', { thread: dweb, command: 'node --run typecheck -- --watch', restarts: 2, restart: { policy: 'on-failure', maxRestarts: 5 } }),
  process(`terminal:${login}:p228`, { thread: login, command: '/bin/zsh -l', terminal: true, startedAt: at - 12 * minute }),
  process(`terminal:${login}:p9`, {
    thread: login,
    command: '/bin/zsh -l',
    terminal: true,
    status: 'failed',
    pid: null,
    exitCode: 1,
    note: 'Exited with code 1.',
    updatedAt: at - 25 * minute,
  }),
  process(`terminal:${dweb}:p9`, {
    thread: dweb,
    command: '/bin/zsh -l',
    terminal: true,
    status: 'failed',
    pid: null,
    exitCode: 1,
    note: 'Exited with code 1.',
    updatedAt: at - 70 * minute,
  }),
  process('lint', {
    thread: gq56,
    command: 'pnpm run lint',
    status: 'failed',
    pid: null,
    exitCode: 2,
    note: 'Exited with code 2.',
    updatedAt: at - 90 * minute,
  }),
  process('build', { command: 'pnpm run build', status: 'exited', pid: null, exitCode: 0, note: 'Exited with code 0.', updatedAt: at - 120 * minute }),
]

const titles = { operation: 'threads.list', reply: { ok: true as const, output: { threads, next: null, empty: [] } } }

/** The status bar's Processes item: its label in words. */
const statusLinesFixture = (processes: ReadonlyArray<Process>) => {
  const running = processes.filter(each => each.status === 'running')
  const lines = running.map(each => `process ${each.name} running · notre ps`)
  return {
    operation: 'processes.statusLines',
    reply: {
      ok: true as const,
      output: { lines, words: lines.length === 1 ? '1 process' : `${lines.length} processes` },
    },
  }
}

/** The status bar's Processes item: its label in words and the rows of its open list. */
const statusFixtures = (processes: ReadonlyArray<Process>, titles: ReadonlyMap<string, string>) => [
  statusLinesFixture(processes),
  { operation: 'processes.statusRows', reply: { ok: true as const, output: processRows({ processes, titles }) } },
]

/** Two threads and one loose process: a dev server on 5173, two terminals, a watcher and a build. */
const fewStatusProcesses: ReadonlyArray<Process> = [
  process('web-dev', {
    thread: login,
    command: 'pnpm --filter @notrecode/web run dev --port 5173',
    ports: { http: 5173 },
    startedAt: at - 40 * minute,
  }),
  process(`terminal:${login}:p9`, { thread: login, command: '/bin/zsh -l', terminal: true, startedAt: at - 12 * minute }),
  process(`terminal:${login}:p228`, { thread: login, command: '/bin/zsh -l', terminal: true, startedAt: at - 6 * minute }),
  process('typecheck-watch', {
    thread: dweb,
    command: 'node --run typecheck -- --watch',
    startedAt: at - 34 * minute,
  }),
  process('build', { thread: null, command: 'pnpm run build', startedAt: at - 20 * minute }),
]

const fewStatusTitles = new Map([
  [login, 'Fix the flaky login test'],
  [dweb, 'dogfood d-web: what colour is the focus ring'],
])

const bundle = '7b2f4c1d-3e5a-4f6b-9c8d-1a2b3c4d5e6f'

/** Fourteen rows in five groups, one very long thread title and one very long command. */
const manyStatusProcesses: ReadonlyArray<Process> = [
  process('workspace-build', {
    thread: login,
    command:
      'pnpm --filter @notrecode/web run build -- --mode production --sourcemap hidden && node --run typecheck -- --watch --verbose --max-old-space-size=8192',
    startedAt: at - 50 * minute,
  }),
  process('web-dev', {
    thread: login,
    command: 'pnpm --filter @notrecode/web run dev --port 5173',
    ports: { http: 5173 },
    startedAt: at - 40 * minute,
  }),
  process('lint-watch', { thread: login, command: 'node --run lint -- --watch', startedAt: at - 30 * minute }),
  process(`terminal:${login}:p9`, { thread: login, command: '/bin/zsh -l', terminal: true, startedAt: at - 12 * minute }),
  process('api-dev', { thread: gq56, command: 'pnpm --filter @notrecode/api run dev', ports: { api: 4100 }, startedAt: at - 38 * minute }),
  process('db-watch', { thread: gq56, command: 'node --watch db/schema.js', startedAt: at - 28 * minute }),
  process('docs-watch', { thread: gq56, command: 'pnpm run docs -- --watch', startedAt: at - 18 * minute }),
  process('preview-dev', {
    thread: dweb,
    command: 'pnpm --filter @notrecode/preview run dev --port 5174',
    ports: { web: 5174 },
    startedAt: at - 36 * minute,
  }),
  process(`terminal:${dweb}:p12`, { thread: dweb, command: '/bin/zsh -l', terminal: true, startedAt: at - 16 * minute }),
  process('types-watch', { thread: dweb, command: 'node --run typecheck -- --watch', startedAt: at - 26 * minute }),
  process('bundle-check', { thread: bundle, command: 'node --run bundle:budget', startedAt: at - 24 * minute }),
  process('bundle-dev', { thread: bundle, command: 'pnpm run dev', ports: { web: 5175 }, startedAt: at - 14 * minute }),
  process('notes', { thread: null, command: 'pnpm run notes', startedAt: at - 10 * minute }),
  process('index', { thread: null, command: 'node --run search:index', startedAt: at - 4 * minute }),
]

const manyStatusTitles = new Map([
  [login, 'Make the release notes and the migration guide agree on every renamed command before the December cut'],
  [gq56, 'gq56 health hint width'],
  [dweb, 'dogfood d-web: what colour is the focus ring'],
  [bundle, 'Trim the web bundle under its budget'],
])

export default defineScenes({
  plugin: 'processes',
  scenes: [
    {
      id: 'processes-empty',
      label: 'Nothing started from here yet',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [{ operation: 'processes.list', reply: { ok: true, output: [] } }],
    },
    { id: 'processes-loading', label: 'Reading the processes', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'processes-error',
      label: 'The read failed',
      state: 'error',
      viewport: 'desktop',
      fixtures: [
        { operation: 'processes.list', reply: { ok: false, error: 'SupervisorUnavailable: no supervisor answers — run `notre processes supervisor`' } },
      ],
    },
    {
      id: 'processes-populated',
      label: 'A dev server, a watcher restarted twice and a terminal running; four finished, folded',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [{ operation: 'processes.list', reply: { ok: true, output: [...machine] } }, titles],
    },
    {
      id: 'processes-phone',
      label: 'The same machine on a phone',
      state: 'phone',
      viewport: 'phone',
      fixtures: [{ operation: 'processes.list', reply: { ok: true, output: [...machine] } }, titles],
    },
    {
      id: 'processes-status-empty',
      label: 'The Processes status list with nothing running',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [
        {
          operation: 'processes.statusLines',
          reply: { ok: true, output: { lines: ['no running process · notre ps'], words: '0 processes' } },
        },
        { operation: 'processes.statusRows', reply: { ok: true, output: processRows({ processes: [], titles: new Map() }) } },
      ],
    },
    {
      id: 'processes-status-error',
      label: 'The Processes status list could not be read',
      state: 'error',
      viewport: 'desktop',
      fixtures: [
        statusLinesFixture(fewStatusProcesses),
        {
          operation: 'processes.statusRows',
          reply: { ok: false, error: 'SupervisorUnavailable: no supervisor answers — run `notre processes supervisor`' },
        },
      ],
    },
    {
      id: 'processes-status-few',
      label: 'The Processes status list: two threads and one loose process',
      state: 'populated',
      viewport: 'desktop',
      fixtures: statusFixtures(fewStatusProcesses, fewStatusTitles),
    },
    {
      id: 'processes-status-many',
      label: 'The Processes status list: fourteen rows in five groups, one long title and command',
      state: 'populated',
      viewport: 'desktop',
      fixtures: statusFixtures(manyStatusProcesses, manyStatusTitles),
    },
    {
      id: 'processes-status-phone',
      label: 'The Processes status list on a phone',
      state: 'phone',
      viewport: 'phone',
      fixtures: statusFixtures(fewStatusProcesses, fewStatusTitles),
    },
  ],
})
