// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Process } from '@maocode/processes/contracts'
import { Effect } from 'effect'
import { LoadLogs, LoadProcesses, ProcessesMessage, ProcessesNoDeps, Restart, Start, Stop } from '../src/web/views/islands/processes-component.ts'

/**
 * The Processes panel (`plans/ui-parity.md` §4.3): every process `processes.list` records, Start/Stop/Restart
 * (`processes.start`, `processes.stop`, `processes.restart`), and the log `processes.logs` returns, refreshed by a
 * Subscription that polls while a log pane is open. Nothing here starts or stops anything without a click.
 */

const process = (name: string, over: Partial<Process> = {}): Process => ({
  name,
  command: `vite --port 5173`,
  cwd: '/p/maocode',
  env: {},
  ports: {},
  restart: { policy: 'never', maxRestarts: 3 },
  status: 'running',
  pid: 4242,
  exitCode: null,
  restarts: 0,
  startedAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
  log: `/p/home/processes/${name}.log`,
  note: null,
  ...over,
})

const logs = (name: string, text: string) => ({ name, text, cursor: text.length, truncated: false })

const button = (name: string) => HtmlLocator.role('button', { name })

const inProcess = (name: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-process', name), locator)

const loaded = (rows: ReadonlyArray<Process>) => ProcessesMessage.Loaded({ rows: [...rows] })

describe('Processes on Effect UI', () => {
  it.effect('scene: with no process started it says how one is started', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProcessesNoDeps, {})
      s.resolve(LoadProcesses, loaded([])).expect(Locator.text('No process started from here yet')).toExist()
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims there is none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProcessesNoDeps, {})
      s.resolve(LoadProcesses, ProcessesMessage.Failed({ message: 'OperationDenied: processes.list is not exposed by this server — add it to server.expose' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('OperationDenied: processes.list is not exposed by this server — add it to server.expose')
        .expect(Locator.text('No process started from here yet'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a row names its status, command and pid, and Stop stops that process', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProcessesNoDeps, {})
      s.resolve(LoadProcesses, loaded([process('dev')]))
        .expect(inProcess('dev', Locator.attr('data-status', 'running')))
        .toExist()
        .expect(inProcess('dev', Locator.text('vite --port 5173')))
        .toExist()
        .expect(inProcess('dev', Locator.text('pid 4242')))
        .toExist()
        .click(inProcess('dev', button('Stop')))
        .expectExact(Stop.make({ name: 'dev' }))
        .resolve(Stop, ProcessesMessage.Stopped({ name: 'dev' }))
        .expect(Locator.text('Stopped dev.'))
        .toExist()
        .expectExact(LoadProcesses)
        .resolve(LoadProcesses, loaded([process('dev', { status: 'stopped', pid: null, exitCode: 0 })]))
        .expect(inProcess('dev', Locator.attr('data-status', 'stopped')))
        .toExist()
    }),
  )

  it.effect('scene: Restart restarts the same process and the list is read again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProcessesNoDeps, {})
      s.resolve(LoadProcesses, loaded([process('dev', { status: 'failed', pid: null, exitCode: 1 })]))
        .click(inProcess('dev', button('Restart')))
        .expectExact(Restart.make({ name: 'dev' }))
        .resolve(Restart, ProcessesMessage.Restarted({ name: 'dev' }))
        .expect(Locator.text('Restarted dev.'))
        .toExist()
        .expectExact(LoadProcesses)
        .resolve(LoadProcesses, loaded([process('dev')]))
    }),
  )

  it.effect('scene: Logs reads the tail, and the pane polls while it is open', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProcessesNoDeps, {})
      s.resolve(LoadProcesses, loaded([process('dev')]))
        .click(inProcess('dev', button('Logs')))
        .expectExact(LoadLogs.make({ name: 'dev' }))
        .resolve(LoadLogs, ProcessesMessage.LoadedLogs(logs('dev', 'VITE v8 ready in 240 ms')))
        .expect(Locator.attr('data-logs', 'dev'))
        .toHaveText('VITE v8 ready in 240 ms')
        // A Subscription, not a timer in the view: the pane refreshes while it is open, and stops when it closes.
        .subscription('logs:"dev"', ProcessesMessage.LoadedLogs(logs('dev', 'VITE v8 ready in 240 ms, page reload')))
        .expect(Locator.attr('data-logs', 'dev'))
        .toHaveText('VITE v8 ready in 240 ms, page reload')
        .click(Locator.attr('data-action', 'close-logs'))
        .expect(Locator.attr('data-logs', 'dev'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Start needs a name and a command, then starts exactly that', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProcessesNoDeps, {})
      s.resolve(LoadProcesses, loaded([]))
        .expect(button('Start'))
        .toBeDisabled()
        .type(HtmlLocator.label('Name'), 'watcher')
        .type(HtmlLocator.label('Command'), 'pnpm run watch')
        .click(button('Start'))
        .expectExact(Start.make({ name: 'watcher', command: 'pnpm run watch' }))
        .resolve(Start, ProcessesMessage.Started({ name: 'watcher' }))
        .expect(Locator.text('Started watcher.'))
        .toExist()
        .expectExact(LoadProcesses)
        .resolve(LoadProcesses, loaded([process('watcher', { command: 'pnpm run watch' })]))
    }),
  )

  it.effect('story: a refused action keeps the rows and says why', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(ProcessesNoDeps, {})
      s.resolve(LoadProcesses, loaded([process('dev')]))
      s.send(ProcessesMessage.ClickedStop({ name: 'dev' })).resolve(
        Stop,
        ProcessesMessage.Failed({ message: 'SupervisorUnavailable: no supervisor — start one from a terminal' }),
      )
      // A failed write keeps every row it read and leaves the reason on the Model: the view draws it as its alert.
      assert.strictEqual(s.model.rows.length, 1)
      assert.strictEqual(s.model.error, 'SupervisorUnavailable: no supervisor — start one from a terminal')
      assert.strictEqual(s.model.busy, false)
    }),
  )
})
