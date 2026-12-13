import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { localConnection } from '@notrecode/sdk'
import { type Process, processOperations, processesList, processesLogs, processesRestart, processesStart, processesStop } from '@notrecode/processes/contracts'
import { Effect, Fiber, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { callsUntil, frameMatching } from './screen-frames.ts'

/**
 * The Processes screen (`plans/work/ui-parity.md` T1.3): the long-running commands this installation started, grouped by
 * status, with `s` to start one, `x` to stop it, `R` to restart it and `l` for a log view that re-reads
 * `processes.logs` while it stays open. The frames come from the real TUI loop and the real kernel over a local
 * connection; each key press is one kernel call the real contract validated, recorded by the implementation.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

const process = (change: Pick<Process, 'name' | 'command' | 'status'> & Partial<Process>): Process => ({
  cwd: '/p/notrecode',
  thread: null,
  env: {},
  ports: {},
  restart: { policy: 'never', maxRestarts: 3 },
  pid: null,
  exitCode: null,
  restarts: 0,
  startedAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  log: '/h/processes/web.log',
  note: null,
  terminal: false,
  ...change,
})

const processes: ReadonlyArray<Process> = [
  process({ name: 'web', command: 'pnpm dev', status: 'running', pid: 4711 }),
  process({ name: 'migrate', command: 'node migrate.mjs', status: 'stopped', exitCode: 0 }),
]

/** What a start, restart or stop did to a process: `processes.list` answers with it, so the reloaded rows show it. */
type Statuses = Readonly<Record<string, Process['status']>>
const listed = (statuses: Statuses): ReadonlyArray<Process> => processes.map(entry => ({ ...entry, status: statuses[entry.name] ?? entry.status }))

/** A log that grows on every read: the view has to re-read it to show another step. */
const logFor = (name: string, read: number) => ({
  process: processes.find(entry => entry.name === name) ?? processes[0]!,
  text: Array.from({ length: Math.min(read, 6) }, (_, index) => `step ${index + 1}: compiling`).join('\n'),
  cursor: read * 24,
  truncated: false,
})

/** The real contracts, with an implementation that answers the samples above and records what the TUI really sent. */
const fixture = (calls: Ref.Ref<ReadonlyArray<Call>>, reads: Ref.Ref<number>, statuses: Ref.Ref<Statuses>) => {
  const record = (operation: string, input: Schema.Json) => Ref.update(calls, all => [...all, { operation, input }])
  const change = (name: string, status: Process['status']) =>
    Effect.andThen(
      Ref.update(statuses, all => ({ ...all, [name]: status })),
      Effect.succeed(processes[0]!),
    )
  return definePlugin({
    id: 'processes-fixture',
    version: '0.1.0',
    operations: processOperations,
    setup: Effect.succeed([
      contribute(processesList).impl({
        name: 'processes-fixture',
        run: input => Effect.andThen(record('processes.list', input), Effect.map(Ref.get(statuses), listed)),
      }),
      contribute(processesLogs).impl({
        name: 'processes-fixture',
        run: input =>
          Effect.gen(function* () {
            yield* record('processes.logs', input)
            const read = yield* Ref.updateAndGet(reads, count => count + 1)

            return logFor(input.name, read)
          }),
      }),
      contribute(processesStart).impl({
        name: 'processes-fixture',
        run: input => Effect.andThen(record('processes.start', input), change(input.name, 'running')),
      }),
      contribute(processesStop).impl({
        name: 'processes-fixture',
        run: input => Effect.andThen(record('processes.stop', input), change(input.name, 'stopped')),
      }),
      contribute(processesRestart).impl({
        name: 'processes-fixture',
        run: input => Effect.andThen(record('processes.restart', input), change(input.name, 'running')),
      }),
    ]),
  })
}

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

/** No thread is open here, so the frame is settled once the runtime answered: nothing else fills the status line. */
const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'processes' && seen.text.includes('● web') && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the log view polls on it, so the frames it draws are the signal a wait needs. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the processes screen', () => {
  live(
    'lists the processes by status, re-reads a log while it stays open, and starts, restarts or stops one',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const reads = yield* Ref.make(0)
        const statuses = yield* Ref.make<Statuses>({ web: 'running', migrate: 'stopped' })
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [fixture(calls, reads, statuses)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready', 'the ready connection')

        yield* term.type('/processes')
        yield* term.press('return')
        const opened = yield* frameMatching(frames, inScreen, 'the process rows')
        assert.include(opened.text, 'Processes · running · 2', 'the title names the status section Tab is in and the row count')
        assert.include(opened.text, '› ● web', 'a running process comes first')
        assert.include(opened.text, 'running · pid 4711 · pnpm dev')
        assert.include(opened.text, '■ migrate', 'a stopped process is in its own section')
        assert.include(opened.text, '[s] Start  [x] Stop twice  [R] Restart twice  [l] Logs  [esc] close')
        assert.deepStrictEqual(yield* Ref.get(calls), [{ operation: 'processes.list', input: {} }])
        yield* snapshot('processes', opened)

        // `l` opens the log view, which re-reads processes.logs while it stays open: the second step appears unasked.
        yield* term.type('l')
        const first = yield* frameMatching(frames, seen => shows(seen, 'step 1: compiling'), 'the log view')
        assert.notInclude(first.text, 'step 2: compiling', 'the view opens on what the action read, before any poll')
        yield* snapshot('processes-logs', first)
        const refreshed = yield* frameMatching(frames, seen => shows(seen, 'step 2: compiling'), 'the log view to refresh itself')
        assert.include(refreshed.text, 'web · running · pid 4711')
        assert.deepStrictEqual((yield* Ref.get(calls)).at(0), { operation: 'processes.list', input: {} })
        assert.strictEqual((yield* Ref.get(calls))[1]?.operation, 'processes.logs')
        assert.deepStrictEqual((yield* Ref.get(calls))[1]?.input, { name: 'web', tail: 200 })

        // Esc goes back to the screen; Tab reaches the stopped section and `s` starts that row's command again.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.press('tab')
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.section === 1, 'the stopped section')
        // `s` starts the selected row's command again; the list reloads with it running.
        const beforeStart = (yield* Ref.get(calls)).length
        yield* term.type('s')
        yield* callsUntil(calls, beforeStart + 2, 'processes.start and the reload')
        assert.deepStrictEqual((yield* Ref.get(calls)).slice(beforeStart), [
          { operation: 'processes.start', input: { name: 'migrate', command: 'node migrate.mjs', cwd: '/p/notrecode' } },
          { operation: 'processes.list', input: {} },
        ])
        const started = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('● migrate'), 'the started process')
        assert.include(started.text, 'running · node migrate.mjs')
        yield* snapshot('processes-started', started)

        // `R` restarts it: the first press arms, the second one runs.
        const beforeRestart = (yield* Ref.get(calls)).length
        yield* term.type('R')
        const armed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === 'R',
          'the armed restart',
        )
        assert.include(armed.text, 'press R again to run it')
        assert.strictEqual((yield* Ref.get(calls)).length, beforeRestart, 'the first press runs nothing')
        yield* snapshot('processes-armed', armed)
        yield* term.type('R')
        yield* callsUntil(calls, beforeRestart + 2, 'processes.restart and the reload')
        assert.deepStrictEqual((yield* Ref.get(calls)).slice(beforeRestart), [
          { operation: 'processes.restart', input: { name: 'migrate' } },
          { operation: 'processes.list', input: {} },
        ])

        // `x` stops it, and only the second press carries the confirmation.
        const beforeStop = (yield* Ref.get(calls)).length
        yield* term.type('x')
        yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.confirming?.action === 'x',
          'the armed stop',
        )
        yield* term.type('x')
        yield* callsUntil(calls, beforeStop + 2, 'processes.stop and the reload')
        assert.deepStrictEqual((yield* Ref.get(calls)).slice(beforeStop), [
          { operation: 'processes.stop', input: { name: 'migrate' } },
          { operation: 'processes.list', input: {} },
        ])

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite, runs the TUI's real loop and waits for two log polls: about 4 s here, more when loaded.
    30_000,
  )
})
