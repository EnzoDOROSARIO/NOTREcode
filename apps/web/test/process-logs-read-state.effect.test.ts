// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Process } from '@notrecode/processes/contracts'
import { Effect } from 'effect'
import { LoadLogs, ProcessesMessage, ProcessesNoDeps, Restart, Stop } from '@notrecode/processes/ui/processes'

/**
 * The log pane's own read state (`plans/work/ui-parity.md` §4.3). A read of `processes.logs` can fail on its own — the
 * supervisor is gone, the record was pruned, the poll's round trip was refused — while nothing about a mutation is
 * wrong and nothing about the process changed. So a log failure is its own outcome, carrying the process it belongs to:
 * it keeps the last good tail, says why beside that tail, and never touches the panel's `busy`, which a pending
 * restart owns. "No output yet." is a claim about an empty *successful* read, so an initial refusal never makes it.
 */

const process = (name: string, over: Partial<Process> = {}): Process => ({
  name,
  command: `vite --port 5173`,
  cwd: '/p/notrecode',
  thread: null,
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
  terminal: false,
  ...over,
})

const logs = (name: string, text: string) => ({ name, text, cursor: text.length, truncated: false })

/** The list's live read: `asked` counts the person's own actions, each of which reads at once. */
const listKey = (asked = 0) => Subscription.keyOf('processes', asked)

const loaded = (rows: ReadonlyArray<Process>) => ProcessesMessage.Loaded({ rows: [...rows] })

const button = (name: string) => HtmlLocator.role('button', { name })

const inProcess = (name: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-process', name), locator)

/** The pane's tail, the one `pre` the open pane draws. */
const tail = (name: string) => Locator.attr('data-logs', name)

/** The refusal the open pane shows beside a tail it could not refresh. */
const refusal = (name: string) => Locator.attr('data-logs-error', name)

const panel = Locator.attr('id', 'processes-panel')

const refused = (name: string, message: string) => ProcessesMessage.LogsRefused({ name, message })

describe('Processes log reads on Effect UI', () => {
  it.effect('scene: an empty successful read says so, and an initial refusal says why instead', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProcessesNoDeps, {})
      s.subscription(listKey(), loaded([process('dev')]))
        .click(inProcess('dev', button('Logs')))
        .expectExact(LoadLogs.make({ name: 'dev' }))
        // An empty answer to a read that happened: the process really wrote nothing, and the pane says so.
        .resolve(LoadLogs, ProcessesMessage.LoadedLogs(logs('dev', '')))
        .expect(tail('dev'))
        .toHaveText('No output yet.')
        .click(Locator.attr('data-action', 'close-logs'))
        .expect(tail('dev'))
        .toBeAbsent()
        // A read that failed is not an empty log: no sentence claims the process wrote nothing.
        .click(inProcess('dev', button('Logs')))
        .expectExact(LoadLogs.make({ name: 'dev' }))
        .resolve(LoadLogs, refused('dev', 'ProcessNotFound: dev — start it again'))
        .expect(tail('dev'))
        .toHaveText('')
        .expect(Locator.text('No output yet.'))
        .toBeAbsent()
        .expect(refusal('dev'))
        .toHaveText('Could not read the output of dev. ProcessNotFound: dev — start it again')
        // The refusal is this pane's, not the panel's: no list-wide alert claims the list failed to read.
        .expect(Locator.attr('id', 'processes-error'))
        .toHaveText('')
    }),
  )

  it.effect('scene: a refused refresh keeps the last good tail, names the process, and leaves the pending restart busy', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProcessesNoDeps, {})
      s.subscription(listKey(), loaded([process('dev')]))
        .click(inProcess('dev', button('Logs')))
        .expectExact(LoadLogs.make({ name: 'dev' }))
        .resolve(LoadLogs, ProcessesMessage.LoadedLogs(logs('dev', 'VITE v8 ready in 240 ms')))
        .expect(tail('dev'))
        .toHaveText('VITE v8 ready in 240 ms')
        .click(inProcess('dev', button('Restart')))
        .expectExact(Restart.make({ name: 'dev' }))
        .keepPending(Restart.make({ name: 'dev' }))
        // The observer refreshes the pane it already shows while the restart is still running, and this refresh is
        // refused: the tail it read before stands, the refusal sits under it, and the restart stays the panel's work.
        .click(inProcess('dev', button('Logs')))
        .expectHas(LoadLogs.make({ name: 'dev' }))
        .resolve(LoadLogs, refused('dev', 'SupervisorUnavailable: no supervisor — start one from a terminal'))
        .expect(tail('dev'))
        .toHaveText('VITE v8 ready in 240 ms')
        .expect(refusal('dev'))
        .toHaveText('Could not read the output of dev. SupervisorUnavailable: no supervisor — start one from a terminal')
        .expect(panel)
        .toHaveAttribute('aria-busy', 'true')
        .expectHas(Restart.make({ name: 'dev' }))
        // The restart answers last, and it is the only thing that clears the panel's busy state.
        .resolve(Restart, ProcessesMessage.Restarted({ name: 'dev' }))
        .subscription(listKey(1), loaded([process('dev')]))
        .expect(panel)
        .toHaveAttribute('aria-busy', 'false')
    }),
  )

  it.effect('scene: a tail for a pane that is not the open one moves nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProcessesNoDeps, {})
      s.subscription(listKey(), loaded([process('dev'), process('web')]))
        .click(inProcess('dev', button('Logs')))
        .expectExact(LoadLogs.make({ name: 'dev' }))
        .resolve(LoadLogs, ProcessesMessage.LoadedLogs(logs('dev', 'dev tail')))
        // A poll answers for the process whose pane is open: another process's tail is not this pane's.
        .subscription('logs:"dev"', ProcessesMessage.LoadedLogs(logs('web', 'web tail')))
        .expect(tail('dev'))
        .toHaveText('dev tail')
        .subscription('logs:"dev"', refused('web', 'ProcessNotFound: web — start it again'))
        .expect(tail('dev'))
        .toHaveText('dev tail')
        .expect(refusal('dev'))
        .toBeAbsent()
    }),
  )

  it.effect('story: a refused read keeps its reason apart from an unrelated mutation refusal, and the next read clears it', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(ProcessesNoDeps, {})
      s.subscription(listKey(), loaded([process('dev')]))
      s.send(ProcessesMessage.ClickedLogs({ name: 'dev' }))
      s.resolve(LoadLogs, ProcessesMessage.LoadedLogs(logs('dev', 'ready in 240 ms')))
      s.send(ProcessesMessage.ClickedStop({ name: 'dev' }))
      s.resolve(Stop, ProcessesMessage.Failed({ message: 'SupervisorUnavailable: no supervisor — start one from a terminal' }))
      // The refresh of the pane already open is refused: that is the log's reason, and it leaves the mutation's alone.
      s.send(ProcessesMessage.ClickedLogs({ name: 'dev' }))
      s.resolve(LoadLogs, refused('dev', 'ProcessNotFound: dev — start it again'))
      assert.strictEqual(s.model.logsError, 'ProcessNotFound: dev — start it again')
      assert.strictEqual(s.model.error, 'SupervisorUnavailable: no supervisor — start one from a terminal')
      assert.strictEqual(s.model.logs, 'ready in 240 ms')
      assert.strictEqual(s.model.busy, false)
      // The next successful read answers for the same pane: that log's refusal goes, the mutation's stays.
      s.send(ProcessesMessage.LoadedLogs(logs('dev', 'ready in 240 ms, page reload')))
      assert.strictEqual(s.model.logsError, '')
      assert.strictEqual(s.model.error, 'SupervisorUnavailable: no supervisor — start one from a terminal')
      assert.strictEqual(s.model.logs, 'ready in 240 ms, page reload')
    }),
  )

  it.effect('story: closing the pane forgets its tail, its refusal and its read state', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(ProcessesNoDeps, {})
      s.subscription(listKey(), loaded([process('dev')]))
      s.send(ProcessesMessage.ClickedLogs({ name: 'dev' }))
      s.resolve(LoadLogs, refused('dev', 'ProcessNotFound: dev — start it again'))
      s.send(ProcessesMessage.ClosedLogs())
      assert.strictEqual(s.model.logsOf, '')
      assert.strictEqual(s.model.logs, '')
      assert.strictEqual(s.model.logsError, '')
      // Closed, an empty read of nothing is not a successful empty read: the sentence waits for a read that happened.
      s.send(ProcessesMessage.ClickedLogs({ name: 'dev' }))
      assert.strictEqual(s.model.logsRead, false)
      s.resolve(LoadLogs, ProcessesMessage.LoadedLogs(logs('dev', '')))
      assert.strictEqual(s.model.logsRead, true)
    }),
  )
})
